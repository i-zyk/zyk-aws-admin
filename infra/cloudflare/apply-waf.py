#!/usr/bin/env python3
"""下发 izyk.online 的 Cloudflare WAF 规则（架构图 04「巡检与安全」的公网入口部分）。

管理三个阶段（phase）的入口规则集，只替换描述以 MANAGED_PREFIX 开头的规则，其他规则原样保留：
- http_request_firewall_custom：巡检放行、拦截扫描路径、请求方法白名单（免费版最多 5 条自定义规则）
- http_request_firewall_managed：显式启用 Cloudflare 免费托管规则集
- http_ratelimit：登录、注册接口按 IP 限流（免费版只有 1 条，周期固定 10 秒）

可以反复运行，结果相同。不打印任何密钥。

用法（仓库根目录）：
    python3 infra/cloudflare/apply-waf.py --dry-run   # 只打印将要下发的规则
    python3 infra/cloudflare/apply-waf.py

需要：
- Cloudflare API Token（只限 izyk.online，权限 Zone WAF Write + Zone Read）：
  环境变量 CLOUDFLARE_API_TOKEN，或 macOS 钥匙串里服务名 cloudflare-waf-token 的条目
  （security add-generic-password -a "$USER" -s cloudflare-waf-token -w）
- AWS CLI 能读取监控栈生成的巡检密钥 zyk-aws-admin/canary-token（profile zyk-iam）
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

ZONE_NAME = "izyk.online"
API = "https://api.cloudflare.com/client/v4"
MANAGED_PREFIX = "zyk-aws-admin:"
CANARY_HEADER = "x-canary-token"
CANARY_SECRET_ID = "zyk-aws-admin/canary-token"
AWS_PROFILE = "zyk-iam"
AWS_REGION = "us-east-2"
FREE_MANAGED_RULESET_NAME = "Cloudflare Managed Free Ruleset"

# 应用自己的域名：生产入口和 PR 预览。其他子域名可能是别的应用，请求方法白名单不作用于它们
APP_HOSTS = '(http.host eq "admin.izyk.online" or http.host wildcard "*.preview.izyk.online")'

# 常见扫描路径：这个站点不会有这些文件；wildcard 不区分大小写
SCANNER_PATHS = [
    "/.env*",
    "/.git*",
    "/.aws*",
    "/wp-admin*",
    "/wp-login.php*",
    "/xmlrpc.php*",
    "/phpmyadmin*",
    "/cgi-bin*",
    "/actuator*",
    "/server-status*",
]

# 和 packages/auth 的限流接口一致
AUTH_PATHS = ["/api/auth/sign-in/email", "/api/auth/sign-up/email"]


def custom_rules(canary_token: str) -> tuple[list[dict], list[dict]]:
    """返回（排在已有规则前面的，排在已有规则后面的）"""
    canary = {
        "description": f"{MANAGED_PREFIX} canary allowlist",
        "expression": f'any(http.request.headers["{CANARY_HEADER}"][*] eq "{canary_token}")',
        "action": "skip",
        # current：跳过本阶段后面的自定义规则；phases：再跳过托管规则和限流
        "action_parameters": {
            "ruleset": "current",
            "phases": ["http_request_firewall_managed", "http_ratelimit"],
        },
        "logging": {"enabled": True},
    }
    scanner = {
        "description": f"{MANAGED_PREFIX} block scanner paths",
        "expression": " or ".join(
            f'http.request.uri.path wildcard "{path}"' for path in SCANNER_PATHS
        ),
        "action": "block",
    }
    methods = {
        "description": f"{MANAGED_PREFIX} allow only GET HEAD POST OPTIONS",
        "expression": f'{APP_HOSTS} and not http.request.method in {{"GET" "HEAD" "POST" "OPTIONS"}}',
        "action": "block",
    }
    return [canary], [scanner, methods]


def managed_rules(free_ruleset_id: str) -> list[dict]:
    return [
        {
            "description": f"{MANAGED_PREFIX} Cloudflare free managed ruleset",
            "expression": "true",
            "action": "execute",
            "action_parameters": {"id": free_ruleset_id},
        }
    ]


def ratelimit_rules() -> list[dict]:
    paths = " ".join(f'"{path}"' for path in AUTH_PATHS)
    return [
        {
            "description": f"{MANAGED_PREFIX} auth endpoints rate limit",
            # 免费版的限流表达式只能用路径等少数字段
            "expression": f"(http.request.uri.path in {{{paths}}})",
            "action": "block",
            "ratelimit": {
                "characteristics": ["ip.src", "cf.colo.id"],
                "period": 10,
                "requests_per_period": 10,
                "mitigation_timeout": 10,
            },
        }
    ]


class Cloudflare:
    def __init__(self, token: str) -> None:
        self._token = token

    def call(self, method: str, path: str, body: dict | None = None) -> dict:
        request = urllib.request.Request(
            API + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            payload = json.load(error)
            if error.code == 404 and method == "GET":
                return payload
            messages = [item.get("message") for item in payload.get("errors", [])]
            sys.exit(f"Cloudflare {method} {path} 失败（HTTP {error.code}）：{messages}")


def read_cloudflare_token() -> str:
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    if token:
        return token
    result = subprocess.run(
        ["security", "find-generic-password", "-s", "cloudflare-waf-token", "-w"],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 or not result.stdout.strip():
        sys.exit("没有 Cloudflare Token：设置 CLOUDFLARE_API_TOKEN，或存进钥匙串 cloudflare-waf-token")
    return result.stdout.strip()


def read_canary_token() -> str:
    result = subprocess.run(
        [
            "aws", "secretsmanager", "get-secret-value",
            "--secret-id", CANARY_SECRET_ID,
            "--query", "SecretString", "--output", "text",
            "--profile", AWS_PROFILE, "--region", AWS_REGION,
        ],
        capture_output=True,
        text=True,
    )
    token = result.stdout.strip()
    if result.returncode != 0 or not token.isalnum():
        sys.exit(f"读取巡检密钥 {CANARY_SECRET_ID} 失败（先部署监控栈）：{result.stderr.strip()}")
    return token


def foreign_rules(rules: list[dict]) -> list[dict]:
    """不归本脚本管的规则：去掉只读字段后原样保留（ref 保留，规则身份不变）"""
    kept = []
    for rule in rules:
        if rule.get("description", "").startswith(MANAGED_PREFIX):
            continue
        kept.append({key: value for key, value in rule.items() if key not in {"id", "version", "last_updated"}})
    return kept


def redact(rules: list[dict], secret: str) -> str:
    return json.dumps(rules, ensure_ascii=False, indent=2).replace(secret, "<巡检密钥>")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="只打印将要下发的规则，不修改")
    args = parser.parse_args()

    cloudflare = Cloudflare(read_cloudflare_token())
    canary_token = read_canary_token()

    zones = cloudflare.call("GET", f"/zones?name={ZONE_NAME}")["result"]
    if len(zones) != 1:
        sys.exit(f"找不到域名 {ZONE_NAME}")
    zone_id = zones[0]["id"]

    rulesets = cloudflare.call("GET", f"/zones/{zone_id}/rulesets")["result"]
    free_ids = [r["id"] for r in rulesets if r["kind"] == "managed" and r["name"] == FREE_MANAGED_RULESET_NAME]
    if len(free_ids) != 1:
        sys.exit(f"找不到 {FREE_MANAGED_RULESET_NAME}")

    before, after = custom_rules(canary_token)
    plans = {
        "http_request_firewall_custom": lambda existing: before + existing + after,
        "http_request_firewall_managed": lambda existing: existing + managed_rules(free_ids[0]),
        "http_ratelimit": lambda existing: existing + ratelimit_rules(),
    }

    for phase, build in plans.items():
        path = f"/zones/{zone_id}/rulesets/phases/{phase}/entrypoint"
        current = cloudflare.call("GET", path)
        existing = foreign_rules(current["result"]["rules"]) if current.get("success") else []
        rules = build(existing)
        print(f"== {phase}：{len(rules)} 条规则（保留已有 {len(existing)} 条）")
        if args.dry_run:
            print(redact(rules, canary_token))
            continue
        result = cloudflare.call("PUT", path, {"rules": rules})["result"]
        for rule in result["rules"]:
            print(f"   {rule['action']:8} {rule.get('description', '')}")


if __name__ == "__main__":
    main()
