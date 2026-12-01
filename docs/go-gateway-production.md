# 生产 Go 网关

Cloudflare Workers → API Gateway HTTP API → 生产 API Lambda → 内网 ALB → 两个 ARM64 Fargate 任务 → RDS PostgreSQL。

- CDK 的 `GoGatewayProd` 管理 ECS 集群和服务、ALB、安全组及日志组。ALB 用 `/ready` 检查 Go 服务及数据库连接，ECS 部署失败会自动回滚。
- 网关使用共享 RDS 实例上的独立生产库 `zyk_go_gateway_prod`。运行账号 `zyk_go_gateway_prod_app` 可读取和插入记录，表由 `zyk_go_gateway_prod_owner` 管理。
- ECS 从 Secrets Manager 的 `zyk-go-gateway/prod/database` 注入连接串。ECR 镜像按摘要固定。生产 SAM 栈已通过 CloudFormation 导出 `zyk-go-gateway-prod-Url` 获取 ALB 地址。

## 初始化生产数据库

仅在初始化生产库时需要此步骤。按 [README 的跳板机说明](../README.md#部署) 建立到基础栈 `DbEndpoint` 的 SSH 转发，本地监听 `15432`。在仓库根目录运行：

```bash
python3 infra/go-gateway/bootstrap-prod-db.py --profile zyk-iam --tunnel-port 15432
```

脚本验证 RDS 证书，创建或复用生产库和运行账号，并输出 `DatabaseCredentialArn`。已存在的生产库发布新镜像时，直接用 `aws secretsmanager describe-secret` 查询该 Secret 的 ARN。

## 合成并核对现有栈

只改生产 Go 网关配置或初始化脚本的 PR 会自动跑类型检查、CDK 离线合成和临时 PostgreSQL 校验。生产 CDK 有改动时，仍需按下面步骤对照线上栈，检查资源差异后再部署。

从基础栈读取 VPC、应用私有子网和 RDS 安全组。以下命令需要 AWS CLI、jq 和仓库的 pnpm 依赖。在仓库根目录开始执行：

```bash
export AWS_PROFILE=zyk-iam AWS_REGION=us-east-2
BASE_STACK=zyk-aws-admin-base
BASE_OUTPUTS=$(aws cloudformation describe-stacks --stack-name "$BASE_STACK" \
  --query 'Stacks[0].Outputs' --output json)
VPC_ID=$(jq -er '.[] | select(.OutputKey == "VpcId") | .OutputValue' <<<"$BASE_OUTPUTS")
APP_SUBNET_IDS=$(jq -er '.[] | select(.OutputKey == "AppSubnetIds") | .OutputValue' <<<"$BASE_OUTPUTS")
DB_SECURITY_GROUP_ID=$(aws cloudformation describe-stack-resource --stack-name "$BASE_STACK" \
  --logical-resource-id DbSecurityGroup --query 'StackResourceDetail.PhysicalResourceId' --output text)
APP_SUBNETS=$(aws ec2 describe-subnets --filters "Name=subnet-id,Values=$APP_SUBNET_IDS" \
  --query 'sort_by(Subnets,&AvailabilityZone)[].{subnetId:SubnetId,availabilityZone:AvailabilityZone}' --output json)
ROUTE_TABLES=$(aws ec2 describe-route-tables --filters "Name=association.subnet-id,Values=$APP_SUBNET_IDS" \
  --query 'RouteTables[].{id:RouteTableId,subnets:Associations[].SubnetId}' --output json)
GATEWAY_NETWORK=$(jq -cn --arg vpcId "$VPC_ID" --arg databaseSecurityGroupId "$DB_SECURITY_GROUP_ID" \
  --argjson subnets "$APP_SUBNETS" --argjson routes "$ROUTE_TABLES" '
    {
      $vpcId, $databaseSecurityGroupId,
      appSubnets: ($subnets | map(.subnetId as $id |
        .routeTableId = ($routes[] | select(.subnets | index($id)) | .id)))
    }')

cd infra/cdk
pnpm exec cdk synth GoGatewayProd --strict -c "gatewayNetwork=$GATEWAY_NETWORK"
pnpm exec cdk diff GoGatewayProd --method=template --fail -c "gatewayNetwork=$GATEWAY_NETWORK"
```

## 构建生产镜像

在 GitHub Actions 选择 **Build production Go gateway image**，从 `main` 手动运行。通过 Go 检查后，流水线构建 `linux/arm64` 镜像并推送到 ECR 的 `zyk-go-gateway`。标签包含 Git 提交、运行编号和尝试次数。运行摘要中的 `ImageDigest` 可直接用于后续部署。

构建任务使用 `go-image-production` 环境，部署分支限制为 `main`。该环境的 `AWS_ACCESS_KEY_ID` 和 `AWS_SECRET_ACCESS_KEY` 来自 `infra/go-gateway/image-publisher.yaml` 管理的专用 IAM 用户，权限仅覆盖镜像推送和摘要核对。

## 部署镜像和回退

在 GitHub Actions 选择 **Deploy production Go gateway image**，从 `main` 手动运行，把构建摘要中的 `ImageDigest` 填到 `image_digest`。运行摘要会记录本次及上一次摘要，并在 ECS 使用指定镜像、ALB 目标健康后标记成功。回退时使用同一个工作流，输入上一次摘要。工作流接受生产构建产出的镜像和最初上线的已验证镜像。

部署任务使用仅允许 `main` 的 `go-deploy-production` 环境。专用凭据只能调用 `infra/go-gateway/image-deployer.yaml` 定义的 Lambda。Lambda 使用现有 CloudFormation 模板，只修改 `ImageDigest` 参数。

## 更新基础设施

生产 CDK 有变更时，核对差异后在 `infra/cdk` 下执行。将 `IMAGE_DIGEST` 设置为已验证的 `linux/arm64` ECR 镜像摘要。

```bash
DB_SECRET_ARN=$(aws secretsmanager describe-secret --secret-id zyk-go-gateway/prod/database \
  --query ARN --output text)
pnpm exec cdk deploy GoGatewayProd -c "gatewayNetwork=${GATEWAY_NETWORK:?}" \
  --parameters "DatabaseCredentialArn=${DB_SECRET_ARN:?}" \
  --parameters "ImageDigest=${IMAGE_DIGEST:?}"
aws ecs wait services-stable --cluster zyk-go-gateway-prod --services go-gateway-prod
```

确认 ALB 目标组有两个健康目标。从允许访问 ALB 的 VPC 环境请求 `/ready`，再从生产应用用已登录会话读取一条既有记录。
