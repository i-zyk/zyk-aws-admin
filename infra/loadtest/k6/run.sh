#!/bin/bash
# 在压测机上跑一轮压测（通过 SSM 下发）：
#   run.sh <名字> <接口路径> <每级每秒请求数，逗号分隔> [每级秒数，默认 60] [失败率超 5% 提前停止：1/0，默认 0]
# 结果：results/<名字>.json.gz（逐请求）、results/<名字>.log（k6 总览）、results/<名字>.txt（10 秒汇总）
set -euo pipefail
NAME=$1 API_PATH=$2 RATES=$3 STEP_SECONDS=${4:-60} ABORT_ON_ERRORS=${5:-0}
cd /opt/loadtest
# 实例角色的临时凭证，交给 k6 签名用
eval "$(aws configure export-credentials --format env)"
export AWS_REGION=us-east-2 API_PATH RATES STEP_SECONDS ABORT_ON_ERRORS
export API_ENDPOINT=${API_ENDPOINT:?}
ulimit -n 65535
set +e
k6 run --quiet --no-color --out "json=results/${NAME}.json.gz" k6/api.js > "results/${NAME}.log" 2>&1
echo "k6 exit code $?" >> "results/${NAME}.log"
set -e
python3 k6/analyze.py "results/${NAME}.json.gz" > "results/${NAME}.txt"
cat "results/${NAME}.txt"
grep -E "http_req_failed|http_reqs|dropped_iterations|vus_max|k6 exit code|level=error" "results/${NAME}.log" || true
