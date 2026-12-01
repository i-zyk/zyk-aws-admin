#!/usr/bin/env bash
set -euo pipefail

mode=${1:-diff}
profile=${AWS_PROFILE:-zyk-iam}
[[ "$mode" == diff || "$mode" == deploy ]]
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
mkdir "$work_dir/database"

aws_preview() {
  aws --profile "$profile" --region us-east-2 --no-cli-pager "$@"
}

stack_output() {
  aws_preview cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" --output text
}

# All dependencies are pinned to wheels for Lambda's Python version.
python3 -m pip install --disable-pip-version-check --no-compile --only-binary=:all: \
  --python-version 3.13 --implementation cp --abi cp313 --platform manylinux2014_x86_64 \
  --ignore-requires-python --no-deps \
  --requirement "$root/infra/preview/database/requirements.txt" --target "$work_dir/database"
cp "$root/infra/preview/database/handler.py" "$work_dir/database/handler.py"
cp "$root/apps/go-gateway/certs/rds-global-bundle.pem" "$work_dir/database/rds-global-bundle.pem"
cp "$root/apps/go-gateway/migrations/001_create_records.sql" "$work_dir/database/001_create_records.sql"

cd "$root/infra/cdk"
pnpm exec cdk synth GoGatewayPreviewTemplate --app 'pnpm exec tsx preview-app.ts' \
  -c releaseTemplate=true --profile "$profile" --output "$work_dir/template" --quiet
export PREVIEW_STACK_TEMPLATE_PATH="$work_dir/template/GoGatewayPreviewTemplate.template.json"
export PREVIEW_DATABASE_ASSET_PATH="$work_dir/database"

if [[ "$mode" == diff ]]; then
  pnpm exec cdk diff PreviewRelease --app 'pnpm exec tsx preview-release-app.ts' \
    --profile "$profile" --output "$work_dir/release" --method=template
  exit 0
fi

database_secret=$(aws_preview secretsmanager describe-secret --secret-id zyk-aws-admin/preview/database-provisioner \
  --query ARN --output text)
pnpm exec cdk deploy PreviewRelease --app 'pnpm exec tsx preview-release-app.ts' \
  --profile "$profile" --output "$work_dir/release" --progress events --require-approval never \
  --parameters "BuildBucketName=$(stack_output zyk-aws-admin-preview-build BuildBucketName)" \
  --parameters "DatabaseHost=$(stack_output zyk-aws-admin-base DbEndpoint)" \
  --parameters "ProvisionerCredentialArn=$database_secret" \
  --parameters "PreviewListenerArn=$(stack_output zyk-go-gateway-dev PreviewListenerArn)" \
  --parameters "PreviewAlbDns=$(stack_output zyk-go-gateway-dev AlbDnsName)" \
  --parameters "AlbSecurityGroupId=$(stack_output zyk-go-gateway-dev AlbSecurityGroupId)" \
  --parameters "PreviewApiDomainArn=$(stack_output zyk-aws-admin-preview-domain DomainArn)"
