# zyk-aws-admin

GitSpace 是一套面向个人的 GitHub 开发者资料管理工具，提供 Web、Android、iOS 和原生鸿蒙客户端。仓库使用 [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack) 创建，通过 pnpm workspace 和 Turborepo 管理应用、共享包和构建任务。

[本地开发](#本地开发) · [架构与数据流](#架构与数据流) · [部署](#部署) · [移动端发布与下载](#移动端发布与下载)

## 功能与入口

| 功能 | 当前实现 |
| --- | --- |
| 注册和登录 | 使用邮箱和密码，Web 与移动端复用 Better Auth 账号体系。 |
| 发现开发者 | `/github-users/new` 支持按关键词搜索 GitHub 个人用户、预览公开资料并加入个人名单。GitHub API 由服务端统一调用。 |
| 管理名单 | Web 的 `/github-users` 和 `/github-users/[id]` 提供名单与详情。Web 和 Expo 应用支持搜索、标签筛选、排序、分页、编辑备注、同步资料、单条及批量删除。原生鸿蒙支持搜索、收藏、编辑、同步和单条删除。 |
| 数据隔离 | `githubUser.*` 要求登录。每个账号只能读写自己添加的记录，同一开发者可分别保存在不同账号下。迁移前缺少归属的历史记录对普通用户隐藏。 |
| 注销账号 | 移动端和网页 `/account-deletion` 支持验证当前密码后永久删除账号、个人名单和登录凭据，并使所有设备的会话失效。 |
| 隐私与联系 | `/privacy` 公开展示隐私政策，`/support` 接收邮箱和留言。两页均提供「返回首页」。 |
| App 下载 | 登录页及工作空间均可打开 `/download`。Android 指向现有 APK 下载入口，iOS 和鸿蒙在配置商店链接前显示「尚未发布」。 |

Web 首页 `/` 和 `/dashboard` 会跳转到 `/github-users`，未登录时进入 `/login`。原始需求和规格见 [PRD](docs/需求.md) 与 [功能规格](specs/README.md)。

联系表单调用 `/api/auth/support-request`，把请求编号、回复邮箱、留言和提交时间保存到 PostgreSQL 的 `support_request` 表。运营人员通过数据库查看，并用留言里的邮箱回复。最新请求的查询语句见 [商店送审材料](docs/store-release/README.md#联系请求处理)。

## 技术栈与项目结构

| 层级 | 技术与职责 |
| --- | --- |
| Web | Next.js 16 App Router、React 19、Tailwind CSS 4、shadcn/ui，使用 OpenNext 部署到 Cloudflare Workers。 |
| Android 和 iOS | Expo 58、React Native 0.88、Expo Router、HeroUI Native、Uniwind，会话存入 SecureStore。 |
| 鸿蒙 | ArkTS、ArkUI、网络服务和 Asset Store，使用 DevEco Studio 或华为命令行工具构建。 |
| 主业务 API | TypeScript、Hono 4、Node.js、tRPC 11、Better Auth、Zod，客户端使用 TanStack Query 管理业务请求。 |
| 应用数据 | PostgreSQL、Prisma 7、`@prisma/adapter-pg`，覆盖账号、会话、开发者名单和联系请求。 |
| Go 网关 | Go、Gin、pgx 连接池和 SQL，提供独立的记录读写及健康检查接口，由 ECS Fargate 运行。 |
| 发布与运维 | GitHub Actions、CodeBuild、Docker、ECR、CDK、SAM、CodeDeploy、CloudWatch、SNS 和 WAF。 |
| 仓库工具 | pnpm workspace、Turborepo、Varlock、Biome、Ultracite、Vitest。 |

```text
zyk-aws-admin/
├── apps/
│   ├── web/          # Next.js 网站及 Cloudflare Worker 代理，本地端口 3001
│   ├── native/       # Expo Android 和 iOS 应用
│   ├── harmony/      # ArkTS 和 ArkUI 原生鸿蒙应用
│   ├── server/       # Hono API、Lambda 入口、数据库迁移和异步同步，本地端口 3000
│   ├── go-gateway/   # Go 网关、Docker 镜像和 SQL 迁移，本地端口 8080
│   └── fumadocs/     # Fumadocs 文档站，本地端口 4000
├── packages/
│   ├── api/          # tRPC 路由、业务逻辑、GitHub 和 Go 网关客户端
│   ├── auth/         # Better Auth、账号注销、联系表单和登录防护
│   ├── db/           # Prisma 模型、迁移、数据库连接和测试工具
│   ├── ui/           # Web 共享组件和主题样式
│   └── config/       # 共享 TypeScript 配置
├── infra/
│   ├── base/、api/、ci/                       # 基础设施、生产应用栈及部署权限
│   ├── cdk/、go-gateway/、preview/             # ECS 网关、镜像发布和 PR 预览
│   ├── monitoring/、dashboard/、security/      # 巡检告警、运维看板和黑名单
│   └── waf/、cloudflare/、android-release/、loadtest/ # 防护、APK 分发和压测
├── .github/workflows/                         # 检查、部署、预览与资源回收
├── docs/                                      # 需求、发布与运维说明
└── specs/                                     # 按功能拆分的需求、设计和任务
```

## 架构与数据流

![GitSpace 项目全流程漫画图，标出公网入口的 Cloudflare WAF 与 Go 网关内网 ALB 的 AWS WAF](docs/gitspace-workflow-comic-waf.png)

```mermaid
flowchart LR
    Clients["Web、Android、iOS、鸿蒙"] --> Edge["Cloudflare WAF 和 Worker"]
    Edge --> Web["OpenNext / Next.js 页面"]
    Edge -->|"认证和 tRPC 请求 · SigV4"| Api["API Gateway HTTP API"]
    Api --> Bff["Hono API Lambda"]
    Bff -->|"Better Auth / tRPC + Prisma"| AppDb[("RDS PostgreSQL · 应用库")]
    Bff -->|"搜索和资料查询"| GitHub["GitHub API"]
    Bff -->|"Go 网关记录读写"| Alb["内网 ALB · AWS WAF"]
    Alb --> Go["ECS Fargate · Go / Gin"]
    Go -->|"pgx + SQL"| GoDb[("RDS PostgreSQL · Go 独立库")]
    Bff -->|"提交后台同步"| Queue["SQS 同步队列"]
    Queue --> Sync["处理 Lambda"]
    Sync --> GitHub
    Sync --> AppDb
    Queue -->|"达到重试上限"| Dlq["死信队列 DLQ"]
```

- **业务与数据职责**。本地 Node 服务和生产 Lambda 共用 Hono 的 `apps/server/src/app.ts`，由 `create-services.ts` 组装共享包。主业务通过 Prisma 访问应用库。Go 网关由已登录的 `goGateway.*` 接口调用，通过内网 ALB 访问 Fargate，使用同一 RDS 实例上的独立数据库。Go 端提供 `/health`、`/ready`、`POST /records` 和 `GET /records/:id`。
- **客户端会话**。生产 Web、Android、iOS 和鸿蒙走同一个公网入口。Web 使用浏览器 Cookie，Expo 使用 Better Auth 的 Expo 插件和 SecureStore，鸿蒙使用 Asset Store 保存会话凭据。GitHub Token 只由服务端读取。
- **生产与预览**。生产走 API Gateway HTTP API 和已有域名。预览使用独立 REST API 和 Lambda，通过 `X-Preview-Id` 把请求送到对应的 PR 资源，详见下文「PR 预览与回收」。

TypeScript 客户端可通过共享的 tRPC 路由类型获得编译期校验，鸿蒙则通过 HTTP 调用同一套接口，并在 ArkTS 中维护对应的数据模型。改动接口字段时需要同步核对鸿蒙模型。Go 网关可独立构建、部署和回退，生产与各预览库仍共用 RDS 实例的连接和容量预算。后台同步入队后即可响应，资料更新时间取决于队列处理进度。

## 注册与登录防护

- 应用开放邮箱注册。账号按个人名单隔离，GitHub 查询仍使用共享的服务端额度。
- 注册、登录和注销接口按 IP 分别限流，各自每 60 秒最多 5 次。联系表单每 60 秒最多 3 次。超限时返回 `429`，本地开发同样启用限流。
- 限流计数存在数据库的 `rateLimit` 表里，服务重启不清空，多个 Lambda 实例共享。
- 客户端 IP 优先取 `x-client-ip` 请求头（生产环境由 Cloudflare Worker 用 `CF-Connecting-IP` 写入并覆盖客户端自带的值），没有时取 `x-forwarded-for`。本地开发直连后端时客户端可以自己伪造这两个请求头，限流只在生产链路上可靠。

## 部署

### PR 预览与回收

1. 仓库内符合工作流条件的 PR 打开、重新打开或更新时，GitHub Actions 判断是否构建预览。仅改根 README 或 `docs/` 下 Markdown 时，预览工作流只做差异检查。仅改生产 Go 网关专用配置时走轻量校验。独立的 [PR 检查工作流](.github/workflows/pr-check.yml) 仍会运行。
2. Jira 可在工单进入「审查中」后，按工单填写的 GitHub PR 编号给对应 PR 加 `jira-preview` 标签。加标签会请求完整预览。Jira 自动化规则在 Jira 中管理，仓库实现的是接收标签事件的 [预览工作流](.github/workflows/preview-build.yml)。
3. GitHub Actions 把 PR 源码归档到 S3，由 CodeBuild 打包 Lambda 和 Cloudflare Worker，构建 `linux/arm64` Go 镜像并推送到 ECR。发布阶段使用 CDK 生成的 CloudFormation 模板和已验证的构建产物。
4. 每个 PR 有独立的 Worker、REST API、API Lambda、Go ECS 服务和数据库凭据。应用库与 Go 库各自独立，复用 RDS 实例。Go 服务复用开发 ECS 集群和内网 ALB，通过目标组隔离。Worker 和 Lambda 分别向预览 API 与 ALB 写入 `X-Preview-Id: pr-<编号>`，让两层按同一个 PR 编号路由。
5. 在 PR 检查详情中查看预览发布任务。预览地址格式为 `https://pr-<编号>.preview.izyk.online`。流水线会验证登录及记录读写。PR 关闭或合并后，`cleanup` 任务回收已创建的 Worker、AWS 预览栈、数据库和凭据，结果可在对应工作流中查看。

- **开发 Go 网关**由 `infra/cdk/dev-app.ts` 管理，提供 PR 预览共用的 ECS 集群和内部 ALB 监听器。在仓库根目录开始执行以下命令，可以对照现有开发栈：

  ```bash
  export AWS_PROFILE=zyk-iam AWS_REGION=us-east-2
  BASE_STACK=zyk-aws-admin-base
  LAMBDA_SG=$(aws cloudformation describe-stacks --stack-name "$BASE_STACK" \
    --query 'Stacks[0].Outputs[?OutputKey==`LambdaSecurityGroupId`].OutputValue | [0]' --output text)
  BASTION_SG=$(aws cloudformation describe-stack-resource --stack-name "$BASE_STACK" \
    --logical-resource-id BastionSecurityGroup --query 'StackResourceDetail.PhysicalResourceId' --output text)
  DEV_SECRET_ARN=$(aws secretsmanager describe-secret --secret-id zyk-go-gateway/dev/database \
    --query ARN --output text)
  DEV_CONTEXT=$(jq -cn --arg lambdaSecurityGroupId "$LAMBDA_SG" \
    --arg bastionSecurityGroupId "$BASTION_SG" --arg databaseSecretArn "$DEV_SECRET_ARN" \
    '{$lambdaSecurityGroupId, $bastionSecurityGroupId, $databaseSecretArn}')
  cd infra/cdk
  pnpm exec cdk diff GoGatewayDev --app 'pnpm exec tsx dev-app.ts' --method=template --fail \
    -c "gatewayDev=$DEV_CONTEXT"
  ```

![GitSpace 部署流程，从基础设施准备、数据库初始化到自动发布和上线验证](docs/deployment-workflow.png)

### 生产环境与运维

- **前端**：`apps/web` 用 OpenNext 打包成 Cloudflare Worker，推送到 main 时由 `.github/workflows/deploy-web.yml` 发布到 `admin.izyk.online`。
- **后端**：`apps/server` 部署到 AWS Lambda（API Gateway HTTP API，IAM 鉴权），用 AWS SAM 管理；浏览器只访问 `admin.izyk.online`，由 Cloudflare Worker 签名后转发过去（见下文「Worker 转发」）。
  - Lambda 入口是 `src/lambda.ts`，本地 Node 入口是 `src/index.ts`，两者共用 `src/app.ts`。
  - `pnpm -F server run build:lambda` 把所有依赖打进 `apps/server/dist-lambda/`（Handler：`index.handler`），部署时不需要 `node_modules`。打包前先 `pnpm run db:generate`。
  - Lambda 上没有 `.env` 和 varlock CLI，环境变量由 `src/lambda-env.ts` 用 zod 校验，规则和 `apps/server/.env.schema` 保持一致。另有两个只在 Lambda 上设置的数据库变量：
    - `DATABASE_POOL_MAX`（连接池上限，设 1）：一个实例同时只处理一个请求，多了也只是空占数据库连接。
    - `DATABASE_IDLE_SESSION_TIMEOUT_SECONDS`（设 60）：连接空闲超过这个秒数由数据库断开。冻结的 Lambda 实例占着的连接因此能很快释放。
    - 压测实测 db.t4g.micro 给应用的连接大约 60 个，占满后所有要查数据库的接口都返回 503（见 `infra/loadtest/README.md`），所以预留并发 × 连接池上限要远小于 60。
    - 实例被唤醒时，第一个查询可能用到已被断开的连接。每个请求的第一个查询是黑名单检查（`isIpBlocked`），遇到这种错误会重试一次。
- **基础设施**（`infra/base/template.yaml`，us-east-2，栈名 `zyk-aws-admin-base`）：VPC（两个可用区，公有 / 应用私有 / 数据库私有子网）、NAT、RDS PostgreSQL 18（`db.t4g.micro`，单可用区）、SSH 跳板机、应用密钥和 Lambda 代码包桶。在本地手动部署：

  ```bash
  cd infra/base
  sam validate --lint
  sam deploy
  ```

  当前基础栈使用 RDS PostgreSQL，开启删除保护并配置删除时保留快照。删除栈前需先处理数据库的删除保护和代码包桶中的对象。
- **登录跳板机**：跳板机不对公网开放任何端口，SSH 经 EC2 Instance Connect Endpoint（输出 `InstanceConnectEndpointId`）走 AWS API 的 HTTPS 隧道，不需要放行本机 IP，开着代理也能用。`~/.ssh/config` 里加：

  ```
  Host zyk-bastion
    HostName <输出 BastionInstanceId>
    User ec2-user
    IdentityFile ~/.ssh/izyk.pem
    ProxyCommand aws ec2-instance-connect open-tunnel --instance-id %h --profile zyk-iam --region us-east-2
  ```

  之后 `ssh zyk-bastion` 登录（跳板机上装了 psql）。从本机连数据库：`ssh -N -L 15432:<输出 DbEndpoint>:5432 zyk-bastion`，窗口开着时本机 `localhost:15432` 就是线上数据库，连接串用 `sslmode=require`（主机名是 localhost，`verify-full` 校验不过）。
- **数据库初始化**（基础栈部署后做一次）：数据库在私有子网里，可以用上面的端口转发在本机操作，或者在 AWS CloudShell 的 VPC 环境里操作（VPC 选基础栈的 VPC，子网选一个应用私有子网，安全组选 `LambdaSecurityGroup`）。数据库强制 TLS，证书用 `https://truststore.pki.rds.amazonaws.com/us-east-2/us-east-2-bundle.pem`。
  1. 用主账号 `zyk_admin`（密码在输出 `DbMasterSecretArn` 指向的密钥里）建应用账号 `zyk_app`，再把数据库所有者改成它：`CREATE ROLE zyk_app LOGIN PASSWORD ...; GRANT zyk_app TO zyk_admin; ALTER DATABASE zyk_aws_admin OWNER TO zyk_app;`。RDS 的主账号不是超级用户，要先把自己加进 `zyk_app` 才能改所有者。应用和迁移都用 `zyk_app`，主账号只做维护。
  2. 用 `zyk_app` 执行 `prisma migrate deploy`，连接串带 `sslmode=require&sslcert=<证书文件的绝对路径>`。CloudShell 里不用装整个仓库：单独 `npm install prisma@<pnpm-lock.yaml 里的版本>`，拷入 `packages/db/prisma`，再写一个只从 `MIGRATE_DATABASE_URL` 读连接串的 `prisma.config.ts`。
  3. 把 `DATABASE_URL`（`zyk_app`，带 `sslmode=verify-full`）和 `GITHUB_TOKEN` 写进应用密钥 `zyk-aws-admin-base/app`，保留 `BETTER_AUTH_SECRET`：先读出当前值，用 `jq` 只改这两个字段，再 `put-secret-value`。不要改模板里这个密钥的 `GenerateSecretString`，改了会重新生成整个密钥，把这两个字段清空。

  CloudShell 闲置一段时间会重置，文件和变量都会丢，要一口气做完。`read -s` 输入密码或 token 的那一行要单独粘贴，否则它会把下一行命令当成输入读走。CloudShell 的 psql 16 对 PostgreSQL 18 执行 `\l` 会报错，可以改查 `pg_database`。
- **应用栈**（`infra/api/template.yaml`，栈名 `zyk-aws-admin-api`）：后端 Lambda（Node 24、arm64、1024 MB、并发上限 10）放在应用私有子网，前面是 HTTP API，只接受 SigV4 签名的请求（`AWS_IAM` 鉴权，没签名返回 403），限速每秒 20 个、突发 50。推送到 main 时由 `.github/workflows/deploy-server.yml` 部署（见下文「后端 CI」）。手动更新已有应用栈时，先确认 CI 栈的权限边界和 CodeDeploy 角色已部署，再从仓库根目录执行：

  ```bash
  pnpm run db:generate
  pnpm -F server run build:lambda
  pnpm -F server run build:migrate
  pnpm -F server run build:sync-worker
  cd infra/api
  sam validate --lint
  API_ID=$(aws cloudformation describe-stack-resource \
    --stack-name zyk-aws-admin-api --logical-resource-id HttpApi \
    --profile zyk-iam --region us-east-2 \
    --query 'StackResourceDetail.PhysicalResourceId' --output text)
  sam deploy --parameter-overrides \
    "MigrationsHash=$(git rev-parse HEAD:packages/db/prisma/migrations)" \
    "GoGatewayUrl=production" "CanaryHttpApiId=${API_ID:?}"
  ```

  **API Lambda 灰度发布**。SAM 为 API Lambda 发布新版本并维护 `live` 别名。CodeDeploy 使用 `Canary10Percent5Minutes`，让新版本先接收 10% 的流量，观察 5 分钟。Lambda 执行错误或 HTTP API 5xx 告警触发时回滚，否则切换到 100% 新版本。Go 网关有自己的镜像发布和回退流程，见 [生产 Go 网关说明](docs/go-gateway-production.md)。

  **GitHub 资料后台同步**。Web 的「同步」按钮由 API Lambda 发任务到 SQS，处理 Lambda 拉取 GitHub 最新资料并更新对应账号在 PostgreSQL 中的记录。入队后可刷新查看「最后同步」。未配置队列的环境使用即时同步。

  - 首次启用时，先使用 `infra/ci/template.yaml` 更新 `zyk-aws-admin-ci`，保留当前栈参数，再发布应用栈。队列和处理 Lambda 由应用栈创建。
  - 任务经过最多 5 次接收仍未处理成功时，SQS 将其转入 `zyk-aws-admin-api-github-sync-dlq`。在处理 Lambda 的日志组 `/aws/lambda/zyk-aws-admin-api-github-sync-worker` 按 SQS `messageId` 查失败原因。
  - 修复后，在 SQS 控制台打开该 DLQ，选 **Start DLQ redrive**，将消息移回源队列 `zyk-aws-admin-api-github-sync`，处理 Lambda 会重新消费。重投时 SQS 会分配新的消息 ID。可先在独立环境验证成功消费、失败进入 DLQ、修复后重投三个步骤。

  - 密钥（`BETTER_AUTH_SECRET`、`DATABASE_URL`、`GITHUB_TOKEN`）在部署时从应用密钥 `zyk-aws-admin-base/app` 读取，写进 Lambda 的环境变量：有权限查看 Lambda 配置的人能在控制台看到明文。
  - 修改应用密钥后要重新部署并把 `SecretRevision` 加 1（`sam deploy --parameter-overrides SecretRevision=2`），否则 CloudFormation 不会重新读取，函数还在用旧值。
  - 输出 `ApiEndpoint` 是接口地址（写在 `apps/web/wrangler.jsonc` 的 `BACKEND_URL`），`WorkerUserName` 是 Worker 签名用的 IAM 用户（只能调用这个接口）。本地测试可以用 curl 自带的签名：`curl --aws-sigv4 "aws:amz:us-east-2:execute-api" --user "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" <ApiEndpoint>/`，返回 `OK`。
  - **数据库迁移**：部署时 CloudFormation 先调用迁移函数（自定义资源 `Migrations`），迁移成功才更新 API 函数；迁移失败整个部署回滚，线上继续跑旧代码。`MigrationsHash`（迁移目录的 git 树哈希）变了才会触发迁移。迁移函数（`apps/server/src/migrate-lambda.ts`）在 VPC 里，用 `packages/db/src/migrate.ts` 执行，和 `prisma migrate deploy` 兼容：同一张 `_prisma_migrations` 表、同样的校验和，`migrate.test.ts` 对照真正的 Prisma 验证，升级 Prisma 后要能通过。已上线的迁移文件不能再改（校验和不一致会报错停下）；某个迁移失败后要先修复数据库并用 `prisma migrate resolve` 标记，才能继续部署。手动补跑：`aws lambda invoke --function-name <输出 MigrateFunctionName> out.json`。
- **后端 CI**（`infra/ci/template.yaml`，栈名 `zyk-aws-admin-ci`，本地手动部署）：当前 GitHub Actions 工作流使用专用 IAM 访问密钥，部署权限分三层：
  - 部署用户 `DeployUser`：密钥存在 GitHub `production` 环境（只允许 main 分支）的 secrets `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`。它只能对应用栈生成和执行变更集、往代码包桶上传，以及把服务角色交给 CloudFormation。
  - CloudFormation 服务角色 `CloudFormationRole`（`production` 环境变量 `AWS_CFN_ROLE_ARN`）：真正创建应用栈资源，限定在应用栈的资源类型和名称前缀；CI 部署过一次后，应用栈会记住这个角色，之后本地部署也用它。
  - 权限边界 `AppBoundary`：服务角色创建或修改的应用 IAM 角色和用户必须挂此边界，限制应用身份可使用的权限。
  - 工作流：Biome、类型检查、测试（PostgreSQL 18 容器）→ 打包 API、迁移和同步处理函数 → `sam deploy --config-env ci --role-arn ...` → 经 `admin.izyk.online` 冒烟测试。基础栈和 CI 栈手动部署。
  - PR 检查（`.github/workflows/pr-check.yml`）：每个提到 main 的 PR 都跑一遍同样的 Biome、全部包的类型检查和测试，问题在合并前暴露。用 `pull_request` 事件，只有只读令牌、拿不到密钥。
  - 换部署密钥：`aws iam create-access-key --user-name <输出 DeployUserName>`，用管道把两个值分别写进 `gh secret set AWS_ACCESS_KEY_ID --env production` 和 `gh secret set AWS_SECRET_ACCESS_KEY --env production`（做法和下文 Worker 密钥一样），再删掉旧密钥。
- **巡检与告警**（`infra/monitoring/template.yaml`，栈名 `zyk-aws-admin-monitoring`，本地手动部署）：CloudWatch Synthetics 巡检每 5 分钟从公网经 Cloudflare 访问一次网站，三步依次检查登录页、`/trpc/healthCheck` 和 `/trpc/readiness`（数据库 `SELECT 1` + Go 网关 `/ready`）。连续两次失败时向 SNS 发送告警，恢复时发送恢复通知。
  - 同一个栈还有数据库连接数告警（`zyk-aws-admin-monitoring-db-connections-high`）：连接数超过 40（应用大约 60 个就会用完）持续 2 分钟就发邮件。
  - 部署（仓库是公开的，告警邮箱不写进仓库，部署时传入）：

    ```bash
    cd infra/monitoring
    sam validate --lint
    sam deploy --parameter-overrides AlertEmail=<你的邮箱>
    ```

    第一次部署后点一下 AWS 发来的订阅确认邮件，之后才能收到告警。刚建好时可能因为还没有巡检数据先告警一次、随后恢复，正好验证邮件通知。
  - 巡检失败时：到 CloudWatch 控制台 → Synthetics → `zyk-admin-site` 看每次运行的报告，里面能看到是哪一步失败、返回的状态码和响应头。`readiness` 失败对外只返回 503，具体原因在 API Lambda 的日志里搜「就绪检查失败」。
  - 巡检请求的 User-Agent 是 `zyk-aws-admin-canary/1.0`，方便在日志里认出巡检流量。User-Agent 谁都能伪造，所以 Cloudflare WAF 按密钥请求头 `x-canary-token` 放行巡检：密钥是这个栈生成的 Secrets Manager 密钥 `zyk-aws-admin/canary-token`，巡检运行时读取；报告不记录请求头，日志里这个头打码。Worker 不转发这个头，AWS 后端看不到。
  - 输出 `AlertTopicArn` 已导出，其他栈的告警也可以发到这个主题。
  - **Slack 通知**。CloudWatch 告警发布到 SNS 后，由 Amazon Q Developer 的 Slack 频道配置转发。先在 AWS 控制台授权 Slack 工作区，再用 [Slack 通知模板](infra/monitoring/slack.yaml) 部署频道配置，传入 `SlackWorkspaceId` 和 `SlackChannelId`。该配置复用监控栈的 SNS 主题，现有邮件订阅可并行接收。
- **AWS WAF**（`infra/waf/template.yaml`，栈名 `zyk-aws-admin-waf`，本地手动部署）：一个 Web ACL 同时挂在 Go 网关的生产和预览两个内网 ALB 上。公网入口的防护由 Cloudflare WAF 提供。规则如下。
  1. 业务黑名单 IP 集合（IPv4、IPv6 各一个），始终拦截；
  2. 按用户 IP 限流，默认 5 分钟 300 次；
  3. AWS 托管规则：Core Rule Set（OWASP Top 10）、Known Bad Inputs、SQL 注入。

  Lambda 调 Go 网关时把用户真实 IP 放在 `X-Client-IP` 请求头里（来自 Worker 写入的 `x-client-ip`，见 `apps/server/src/context.ts`），黑名单和限流都按这个头识别用户。被拦截时 ALB 返回 403，Go 客户端转成 `FORBIDDEN` / `REQUEST_BLOCKED`，前端提示「请求被安全策略拦截」。
  - 部署（`RuleAction=Count` 只记录不拦截，确认没有误判后改成 `Block` 再部署一次）：

    ```bash
    cd infra/waf
    sam validate --lint
    PROD_ALB=$(aws elbv2 describe-load-balancers --names zyk-go-gateway-prod --query 'LoadBalancers[0].LoadBalancerArn' --output text)
    DEV_ALB=$(aws elbv2 describe-load-balancers --names zyk-go-gateway-dev --query 'LoadBalancers[0].LoadBalancerArn' --output text)
    sam deploy --parameter-overrides ProdAlbArn=$PROD_ALB DevAlbArn=$DEV_ALB RuleAction=Count
    ```

  - 请求日志在 CloudWatch Logs 的 `aws-waf-logs-zyk-aws-admin-go-gateway`（保留 14 天），每条规则在 CloudWatch 指标 `AWS/WAFV2` 下有命中数。
- **Cloudflare WAF**（`infra/cloudflare/apply-waf.py`，本地手动运行）：公网入口的防护，免费版。脚本只替换描述以 `zyk-aws-admin:` 开头的规则，其他规则（比如登录、注册接口的请求方法限制）原样保留，可以反复运行。
  - 自定义规则：带正确 `x-canary-token` 的巡检请求跳过后面所有规则、托管规则和限流；常见扫描路径（`/.env`、`/.git`、`/wp-admin` 等）直接拦截；生产和预览域名只允许 GET、HEAD、POST、OPTIONS。
  - 托管规则：显式启用 Cloudflare Managed Free Ruleset（Log4Shell 等已知漏洞特征）。
  - 限流：登录、注册接口同一 IP 10 秒超过 10 次，拦截 10 秒（返回 429，`error code: 1015`）。后端还有 60 秒 5 次的登录限流。
  - 运行：需要一个只限 `izyk.online`、权限为 Zone WAF Write + Zone Read 的 Cloudflare API Token，放在环境变量 `CLOUDFLARE_API_TOKEN` 或 macOS 钥匙串（`security add-generic-password -a "$USER" -s cloudflare-waf-token -w`），以及能读取巡检密钥的 AWS 凭据。

    ```bash
    python3 infra/cloudflare/apply-waf.py --dry-run   # 先看要下发的规则（密钥打码）
    python3 infra/cloudflare/apply-waf.py
    ```

  - 更换巡检密钥：`aws secretsmanager put-secret-value --secret-id zyk-aws-admin/canary-token --secret-string <新值>`，再运行一次脚本。新值只能是字母和数字。
- **业务黑名单**（`packages/auth/src/security.ts` + `infra/security/template.yaml`，栈名 `zyk-aws-admin-security`，本地手动部署）：同一 IP 15 分钟内登录失败 20 次，就拉黑 1 小时。
  1. Better Auth 的后置钩子统计密码错误。计数用一条 `INSERT … ON CONFLICT DO UPDATE … RETURNING` 原子完成，多个 Lambda 实例并发也只会拉黑一次。IP 只认 Worker 写入的 `x-client-ip`。
  2. 达到阈值时写进 `blocked_ip` 表。之后这个 IP 访问 `/trpc/*` 和 `/api/auth/*` 一律 403（`apps/server/src/app.ts`），应用层立即生效。
  3. 同时发一个事件到 EventBridge 总线 `zyk-aws-admin-security`（source `zyk-aws-admin.auth`，detail-type `IP Blocked`）。总线上的事件存档 30 天，可以回放。
  4. 规则触发黑名单 Lambda `zyk-aws-admin-blocklist`：把 IP 加进 AWS WAF 的黑名单 IP 集合；用 EventBridge Scheduler 在到期时调用自己，把 IP 移出集合；给告警主题发邮件。

  只有生产 Lambda 配置了总线名（API 栈参数 `SecurityEventBusName`），本地和 PR 预览只记日志。CI 栈的权限边界只允许往这一个总线发事件。
  - 部署顺序：先 WAF 栈和监控栈（安全栈引用它们的导出值），再 `cd infra/security && sam deploy`，最后部署 API 栈。
  - 手动验证整条链路（不经过应用，测试 IP 用文档专用网段）：

    ```bash
    UNTIL=$(date -u -v+3M +%Y-%m-%dT%H:%M:%S.000Z)
    aws events put-events --entries "[{\"EventBusName\":\"zyk-aws-admin-security\",\"Source\":\"zyk-aws-admin.auth\",\"DetailType\":\"IP Blocked\",\"Detail\":\"{\\\"type\\\":\\\"ip-blocked\\\",\\\"ip\\\":\\\"203.0.113.250\\\",\\\"failures\\\":20,\\\"reason\\\":\\\"login-failures\\\",\\\"blockedUntil\\\":\\\"$UNTIL\\\"}\"}]"
    ```

    之后 WAF 黑名单 IP 集合里会出现 `203.0.113.250/32`，Scheduler 分组 `zyk-aws-admin-blocklist` 里有一个解封任务，告警邮箱收到一封邮件；3 分钟后 IP 被移出集合，任务自动删除。
  - 两个告警，出错就发邮件到监控栈的告警主题：黑名单 Lambda 出错（`zyk-aws-admin-security-blocklist-function-errors`）、EventBridge 投递失败（`zyk-aws-admin-security-event-delivery-failed`）。这两处坏了，应用层拦截照常，但 WAF 那层会悄悄失效。
- **运维安全看板**（`infra/dashboard/template.yaml`，栈名 `zyk-aws-admin-dashboard`，本地手动部署，`cd infra/dashboard && sam deploy`）：CloudWatch 仪表盘 `zyk-aws-admin-ops`，从上到下是告警状态和巡检、HTTP API 和 API Lambda（并发数画了预留并发上限的红线）、Go 网关的 ALB 和 ECS、RDS、AWS WAF 和业务黑名单，最后是 Cloudflare 控制台的链接（Cloudflare 的数据不在 AWS）。
  - 在 AWS CloudWatch 控制台查看看板。仪表盘读取其他栈的指标和日志，请在监控栈、安全栈之后部署。
  - 函数名、ALB、数据库这些由 CloudFormation 生成的名字写在模板参数的默认值里，对应的栈重建后要更新。
  - WAF 日志里的 `httpRequest.clientIp` 是 API Lambda 在 VPC 里的内网地址，真实用户 IP 要从 `X-Client-IP` 请求头里取，看板的日志查询就是这么做的。
- 模板里会上传到 AWS 的文字（栈说明、参数说明、输出说明、资源 `Metadata`）用英文，中文在 CloudFormation 里会变成 `???`；中文说明写在 `#` 注释里。
- **Worker 转发**：`apps/web/worker.ts` 是 Worker 的自定义入口，`/api/auth/*` 和 `/trpc/*` 由 `src/lib/backend-proxy.ts` 签名（SigV4）后转发给 `BACKEND_URL`，其他路径交给 OpenNext 生成的 Next.js。服务端渲染检查登录（`src/lib/require-session.ts`）也直接签名调用后端，本地 `next dev` 直连 `NEXT_PUBLIC_SERVER_URL`。
  - 转发的客户端请求头为 `accept`、`content-type`、`cookie`、`expo-origin`、`origin` 和 `user-agent`。Worker 用 Cloudflare 的 `CF-Connecting-IP` 设置 `x-client-ip`，供后端登录限流使用。预览 Worker 还会按部署配置写入 `X-Preview-Id`。
  - 签名用的访问密钥是 Worker secrets `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`，部署时不会被覆盖。生成或更换（先在 `apps/web` 下 `npx wrangler login`；`<用户名>` 是应用栈输出 `WorkerUserName`）：

    ```bash
    KEY_JSON=$(aws iam create-access-key --user-name <用户名> --output json)
    jq -r .AccessKey.AccessKeyId <<<"$KEY_JSON" | npx wrangler secret put AWS_ACCESS_KEY_ID --name zyk-aws-admin-web
    jq -r .AccessKey.SecretAccessKey <<<"$KEY_JSON" | npx wrangler secret put AWS_SECRET_ACCESS_KEY --name zyk-aws-admin-web
    unset KEY_JSON
    ```

    换新密钥后用 `aws iam delete-access-key` 删掉旧的（一个 IAM 用户最多两个密钥）。密钥泄露时也这样处理：拿到它的人只能像 Worker 一样调用接口，但能伪造 `x-client-ip` 绕过登录限流。
  - 本地构建（`pnpm -F web run cf:build`）要能访问 Google Fonts，开着代理时设 `HTTPS_PROXY`。
- 页面和接口使用同一个域名，所以登录 Cookie 是 `SameSite=Lax`。

## 移动端发布与下载

| 渠道 | 构建与发布流程 |
| --- | --- |
| Android 官网 APK | 用 EAS 的 `apk-release` 构建签名 APK，使用 `infra/android-release/publish.sh` 校验签名、版本和文件内容，再上传私有 S3 桶并通过 CloudFront 分发。Web 下载页链接到由 CloudFront 提供的稳定下载入口。 |
| Google Play | 用 EAS 的 `store-release` 构建 Android App Bundle（AAB），经 Play Console 上传和审核。 |
| iOS | 用 EAS 的 `store-release` 构建签名的 iOS 安装包，经 App Store Connect 分发到 TestFlight 或提交 App Store 审核。iOS 构建读取 `apps/native/app.json` 中的 `ITSAppUsesNonExemptEncryption` 字段。 |
| 鸿蒙 | 用 DevEco Studio 或华为命令行工具构建，输出调试 HAP 或发布 App Pack（`.app`）。发布包完成签名后通过 AppGallery Connect 提交。 |

Android 官网分发命令见 [APK 下载发布](docs/android.md#android-apk-下载发布)。隐私政策、账号删除链接、应用截图和审核账号填写说明见 [商店送审材料](docs/store-release/README.md)。鸿蒙构建、签名和送审步骤见 [鸿蒙工程说明](apps/harmony/README.md)。iOS 和鸿蒙取得对外分发链接后，在 [`/download` 页面配置](apps/web/src/app/download/page.tsx) 填入对应链接。

## 本地开发

### 安装与启动

1. 准备开发用 PostgreSQL 数据库、Node.js 和 `package.json` 指定的 pnpm 版本。在仓库根目录运行 `pnpm install`。
2. 按下文「环境配置」填写 `apps/server/.env`、`apps/web/.env` 和所需的移动端配置。
3. 在开发库应用现有迁移并启动项目。

   ```bash
   pnpm run db:generate
   pnpm -F @zyk-aws-admin/db run db:migrate:deploy
   pnpm run dev
   ```

Web 默认在 `http://localhost:3001`，Hono API 在 `http://localhost:3000`。仅开发 Web 时，可在两个终端分别运行 `pnpm run dev:server` 和 `pnpm run dev:web`。开发、类型检查和构建（含 CI）前均需生成 Prisma Client。修改 Prisma 模型后重新运行 `pnpm run db:generate`，并用 `pnpm run db:migrate` 为开发库创建迁移。需要快速同步开发库时可用 `pnpm run db:push`。

### 移动端和 Go 网关

- Android 和 iOS 可从仓库根目录运行 `pnpm -F native run android` 或 `pnpm -F native run ios`，构建并启动原生应用。模拟器的 API 地址和端口转发见 [Android 本地运行](docs/android.md#本地运行)，设备配置见 [Expo 开发构建](https://docs.expo.dev/develop/development-builds/introduction/)。
- 鸿蒙可在 DevEco Studio 打开 `apps/harmony`，也可用 `hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon` 构建。应用默认使用生产入口，预览验证时按 [鸿蒙工程说明](apps/harmony/README.md#本地构建) 配置对应的 HTTPS 地址。
- Go 网关可独立运行。为 Go 准备本地 PostgreSQL 库并执行 [`apps/go-gateway/migrations/`](apps/go-gateway/migrations) 下的迁移，在 Go 进程环境中为 `DATABASE_URL` 设置该库的连接串。从 `apps/go-gateway` 执行 `go run .`，用 `http://localhost:8080/ready` 检查就绪状态。需要通过本地 Hono 调用时，在 `apps/server/.env` 增加 `GO_GATEWAY_URL=http://localhost:8080`。

### 悬浮运维助手

已登录的 GitSpace 工作台会按权限显示右下角的「运维助手」。小球打开聊天面板，支持服务检查、告警、工单草稿和 Jev 自然语言分流。GitSpace API 将请求转给独立的 Ops Agent，浏览器只使用现有登录会话。

本地演示在 Ops Agent 环境与 `apps/server/.env` 使用相同的 `OPS_AGENT_TOKEN`（至少 32 字符），然后在 GitSpace API 配置：

```dotenv
OPS_AGENT_ORIGIN=http://127.0.0.1:4317
OPS_DEMO=true
```

启动两边的服务，登录并打开 `/github-users`。输入框提交的原文交给 Jev 识别意图，演示模式只把查询结果换成模拟观测。快捷检查直接运行选定流程，无需 Jev 密钥。生产启用需要一套可从 GitSpace API 访问的 HTTPS Ops Agent、相同的服务令牌，以及 `OPS_OPERATOR_USER_IDS` 中列出的 Better Auth 用户 ID。生产使用运维白名单，Jev 与数据源凭据由 Ops Agent 自己加载。

## 界面定制

Web 使用 `packages/ui` 提供的 shadcn/ui 组件与样式。

- 在 `packages/ui/src/styles/globals.css` 修改设计变量和全局样式。
- 在 `packages/ui/src/components/` 修改共享组件。
- 在 `packages/ui/components.json` 或 `apps/web/components.json` 调整 shadcn 的路径别名和样式配置。

在仓库根目录执行以下命令可添加共享组件。仅供 Web 应用使用的组件在 `apps/web` 下添加。

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

共享组件的导入方式如下。

```tsx
import { Button } from "@zyk-aws-admin/ui/components/button";
```

## 环境配置

| 配置文件 | 开发环境所需变量 |
| --- | --- |
| `apps/server/.env` | `DATABASE_URL`、`BETTER_AUTH_SECRET`（至少 32 个字符）、`BETTER_AUTH_URL`（本地为 `http://localhost:3000`）、`CORS_ORIGIN`（本地为 `http://localhost:3001`）。可选的 `GITHUB_TOKEN` 只在服务端用于查询公开资料，未配置时受 GitHub 未认证额度限制。 |
| `apps/web/.env` | `NEXT_PUBLIC_SERVER_URL`，本地通常为 `http://localhost:3000`。 |
| `apps/native/.env` | `EXPO_PUBLIC_SERVER_URL`，填写模拟器或真机可以访问的 API 地址。 |

每个应用用 `.env.schema` 声明变量。安装依赖时，Varlock 生成对应的 `src/env.ts`，修改声明后执行 `pnpm run env:generate`。提交变量声明，密钥放在 Git 忽略的 `.env` 或部署平台的密钥配置中。应用使用生成的 `ENV`，共享数据库与认证包从应用接收配置或初始化好的实例。 [Varlock 多包仓库说明](https://varlock.dev/guides/monorepos/)

`bunfig.toml` 关闭 Bun 自动加载 `.env`。本地应用由框架集成或服务端入口加载 Varlock。运行依赖 Varlock 的独立 Node 或 Bun 命令时，应从对应应用目录执行。`env:generate` 只生成 TypeScript 文件，实际环境值在运行时加载。生产 Lambda 由部署模板注入环境变量，并使用 Zod 校验。

## 代码检查与测试

使用 Biome 和 Ultracite 检查代码格式及质量。

```bash
pnpm run check
pnpm run check-types
pnpm run test
```

`packages/api`、`packages/auth` 和 `packages/db` 使用 Vitest。需要 PostgreSQL 的测试根据 `DATABASE_URL` 在同一实例上创建各自的 `*_test` 数据库并应用迁移。`apps/native` 使用 Node.js 测试运行器检查会话状态。Go 网关在 `apps/go-gateway` 下执行 `go test ./...`，鸿蒙使用 DevEco 或 Hvigor 构建验证。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm run dev` | 并行启动配置了 `dev` 脚本的应用。 |
| `pnpm run dev:web` / `pnpm run dev:server` / `pnpm run dev:native` | 单独启动 Web、后端或 Expo 开发服务。 |
| `pnpm run build` | 构建配置了 `build` 脚本的工作区项目。 |
| `pnpm run check` / `pnpm run fix` | 检查格式及代码质量，或自动修复可修复的问题。 |
| `pnpm run check-types` / `pnpm run test` | 检查 TypeScript 类型，或运行项目测试。 |
| `pnpm run db:generate` | 生成 Prisma Client。 |
| `pnpm run db:migrate` / `pnpm run db:push` | 为开发库创建并应用迁移，或直接同步模型。 |
| `pnpm -F @zyk-aws-admin/db run db:migrate:deploy` | 应用已有的迁移。 |
| `pnpm run db:studio` | 打开 Prisma Studio，查看本地配置连接的数据库。 |
| `pnpm run env:generate` | 根据 `.env.schema` 重新生成环境变量类型。 |
| `pnpm run auth:generate` | 根据 Better Auth 配置重新生成认证模型。 |

### 生成 Better Auth 数据模型

调整认证插件或模型选项后，在仓库根目录执行 `pnpm run auth:generate`。脚本在 `apps/server` 目录中通过 Varlock 运行 Better Auth CLI，从 `src/services.ts` 加载认证实例。检查 `packages/db/prisma/schema/auth.prisma` 的变更，再生成 Prisma Client 并按需创建和应用迁移。
