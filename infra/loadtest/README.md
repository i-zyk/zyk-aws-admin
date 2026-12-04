# 压测

学习计划第 1 项：找出系统在多大压力下开始出错、先坏在哪一层。

## 怎么跑

1. 建压测机：`cd infra/loadtest && sam deploy`。这会在基础 VPC 的公有子网里开一台 c7i-flex.large，装好 k6。
   - 账户是免费套餐，只能开免费套餐可用的实例类型。
   - 没有入站端口，只能通过 SSM 操作。
   - 开机 3 小时后自动关机销毁。
2. 把 `k6/` 目录传上去，执行压测：

   ```bash
   API_ENDPOINT=https://<api-id>.execute-api.us-east-2.amazonaws.com \
     k6/run.sh <名字> /trpc/readiness 50,100,200 60 1
   ```

   - 参数依次是：接口路径、每一级的每秒请求数、每级秒数、失败率超过 5% 是否提前停止。
   - 请求用实例角色做 SigV4 签名，直接发给 HTTP API，不经过 Cloudflare。
   - 每个请求带一个随机的 `x-client-ip`（100.64.0.0/10）模拟不同用户，否则 Go 网关前的 AWS WAF 会按 IP 限流。
   - 输出按 10 秒汇总：实际每秒请求数、成功率、p50/p95/p99、状态码。
3. 测完删栈：`sam delete`。

### 要放开生产限制时

先记下原值，测完改回去，再用漂移检测确认没有残留：

```bash
# 原值：API 每秒 20 个、突发 50；Lambda 预留并发 10（infra/api/template.yaml）
aws apigatewayv2 update-stage --api-id <api-id> --stage-name '$default' \
  --default-route-settings DetailedMetricsEnabled=false,ThrottlingBurstLimit=1000,ThrottlingRateLimit=2000
aws lambda put-function-concurrency --function-name <函数名> --reserved-concurrent-executions 50
# 测完
aws apigatewayv2 update-stage --api-id <api-id> --stage-name '$default' \
  --default-route-settings DetailedMetricsEnabled=false,ThrottlingBurstLimit=50,ThrottlingRateLimit=20
aws lambda put-function-concurrency --function-name <函数名> --reserved-concurrent-executions 10
aws cloudformation detect-stack-drift --stack-name zyk-aws-admin-api
```

漂移检测平时就会报一处 `HttpApiApiGatewayDefaultStage` 的 `/AccessLogSettings/DestinationArn`。这是 ARN 写法不同造成的误报，可以忽略。

## 2026-12-04 的结果

两个接口都是公开的：
- `/trpc/healthCheck`：只返回 OK，但带了 `x-client-ip` 的请求要先查一次黑名单表，所以也会碰数据库；
- `/trpc/readiness`：查数据库，再经过 WAF 调 Go 网关。

| 轮次 | 配置 | 接口 | 结果 |
|---|---|---|---|
| A | 原配置：API 每秒 20 个，并发 10 | healthCheck，每秒 5→60 个 | 每秒 20 个以内全部成功，p95 约 23ms。超过的部分立刻返回 429（约 3ms），放行的请求延迟不变。 |
| B1 | API 每秒 2000 个，并发 50 | healthCheck，每秒 50→800 个 | 每秒 800 个时成功率 99.9%，p95 约 20ms。偶尔有一批 503，原因是 Lambda 并发碰到了 50。 |
| B2 | 同上 | readiness，每秒 50→600 个 | 每秒 600 个时成功率 99.9%，p95 约 26ms。同样偶尔因 Lambda 并发碰顶出现 503。数据库连接 61，数据库 CPU 19%，Go CPU 30%（每秒 400 个时）。 |
| B3 | 并发调到 100 | readiness，从每秒 400 个开始 | **崩溃**：失败率 5～10%，p95 1.7 秒，34 秒后自动停止。数据库连接被占满（Prisma `P2037`），所有要查数据库的接口都返回 503。 |

### 结论

1. **真正的崩溃点是数据库连接数，而不是 CPU。**
   - db.t4g.micro 留给应用账号的连接大约 60～65 个。
   - 每个 Lambda 实例的连接池最多 2 个连接（`DATABASE_POOL_MAX`），所以并发 × 2 必须小于这个数。
   - 并发 50 时连接数到了 61，已经贴着上限；并发 100 时直接耗尽。
2. **Lambda 实例被冻结后，仍然占着数据库连接。**
   - 压测停止、并发调回 10 之后，数据库仍然有约 2 分钟（09:06～09:08 UTC）返回 P2037。
   - 连接数要到大约 10 分钟后才回到正常水平，因为那批冻结的实例要等 Lambda 回收。
   - 所以“临时调高并发”本身就有风险：调回去以后，影响还会持续一段时间。
3. **并发要按“每秒请求数 × 耗时”来估，还要给尖峰留余量。**
   - 每秒 800 个请求、每个约 5ms，平均只需要 4 个并发。
   - 但数据库只要偶尔慢上几十毫秒，同时在等的请求就会冲到 50，被 Lambda 限流（503）。
4. **现有的两道保护是对的，而且很保守。**
   - 每秒 20 个请求加上并发 10，最多只用 20 个数据库连接。
   - 测下来，并发 50 时可以稳定承受每秒 400～600 个请求。

### 可以改进的方向（还没做）

- **调整限制：** 并发调到约 25（× 2 = 50 个连接，留出余量给迁移、跳板机和突发），API 限流同步调高到每秒 100～200 个。
- **减少每个实例的连接：** 把 `DATABASE_POOL_MAX` 降到 1，同样的连接数可以支撑双倍的并发。
- **自动清理空闲连接：** 在数据库参数组里设 `idle_session_timeout`，让数据库主动断开冻结实例占着的空闲连接。
- **用 RDS Proxy：** 由它统一管理连接，Lambda 实例多少就和数据库连接数脱钩了。最少按 2 vCPU 计费，约 $22/月。
- **加告警：** 数据库连接数超过 50 时发邮件（看板上已经能看到连接数）。
