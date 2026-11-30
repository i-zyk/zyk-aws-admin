"""Remove a preview Worker and its custom domain using the Cloudflare API."""

import argparse
import json
import os
import re
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


def cloudflare_request(account, token, path, *, method="GET", missing_ok=False):
    request = Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/workers/{path}",
        headers={"Authorization": f"Bearer {token}"},
        method=method,
    )
    try:
        with urlopen(request, timeout=30) as response:
            body = response.read()
    except HTTPError as error:
        if missing_ok and error.code == 404:
            return None
        raise RuntimeError(f"Cloudflare {method} {path} failed with HTTP {error.code}") from None
    if not body:
        return None
    data = json.loads(body)
    if not data.get("success"):
        codes = [error["code"] for error in data.get("errors", [])]
        raise RuntimeError(f"Cloudflare {method} {path} failed with codes {codes}")
    return data.get("result")


def remove_worker(account, token, pr):
    hostname = f"pr-{pr}.preview.izyk.online"
    script = f"zyk-aws-admin-web-pr-{pr}"
    by_host = f"domains?{urlencode({'hostname': hostname})}"
    by_service = f"domains?{urlencode({'service': script})}"
    domains = cloudflare_request(account, token, by_host)
    other_domains = cloudflare_request(account, token, by_service)
    if (
        len(domains) > 1
        or any(item["hostname"] != hostname or item["service"] != script for item in domains)
        or any(item["hostname"] != hostname or item["service"] != script for item in other_domains)
    ):
        raise ValueError("Cloudflare Worker or domain belongs to a different deployment")
    for domain in domains:
        cloudflare_request(
            account, token, f"domains/{quote(domain['id'], safe='')}",
            method="DELETE", missing_ok=True,
        )
    cloudflare_request(account, token, f"scripts/{script}", method="DELETE", missing_ok=True)
    if cloudflare_request(account, token, by_host):
        raise RuntimeError("Preview domain is still attached after deletion")
    print(f"Cloudflare Worker and custom domain removed for pr-{pr}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pr")
    args = parser.parse_args()
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[1-9][0-9]{0,9}", args.pr) or not re.fullmatch(r"[0-9a-f]{32}", account):
        raise ValueError("Invalid preview number or Cloudflare account identifier")
    remove_worker(account, os.environ["CLOUDFLARE_API_TOKEN"], args.pr)


if __name__ == "__main__":
    main()
