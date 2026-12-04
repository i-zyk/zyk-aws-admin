"""把 k6 --out json 的逐请求结果按 10 秒汇总：实际每秒请求数、各状态码占比、延迟 p50/p95/p99。

用法：python3 analyze.py results.json.gz
状态码 0 表示没拿到响应（超时、连接被拒）。dropped 是 k6 来不及发出的请求（虚拟用户不够用）。
"""

import gzip
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime

BUCKET_SECONDS = 10


def parse_time(text):
    """k6 的时间带纳秒（9 位小数）和时区，Python 3.9 的 fromisoformat 只认 6 位小数"""
    text = re.sub(r"\.(\d+)", lambda m: "." + m.group(1)[:6].ljust(6, "0"), text.replace("Z", "+00:00"))
    return datetime.fromisoformat(text).timestamp()


def percentile(values, p):
    if not values:
        return 0.0
    values = sorted(values)
    index = min(len(values) - 1, int(round(p / 100 * (len(values) - 1))))
    return values[index]


def main(path):
    durations = defaultdict(list)
    statuses = defaultdict(Counter)
    dropped = Counter()
    opener = gzip.open if path.endswith(".gz") else open
    start = None
    with opener(path, "rt") as lines:
        for line in lines:
            point = json.loads(line)
            if point.get("type") != "Point":
                continue
            metric = point["metric"]
            if metric not in ("http_req_duration", "dropped_iterations"):
                continue
            data = point["data"]
            at = parse_time(data["time"])
            start = at if start is None else min(start, at)
            bucket = int(at // BUCKET_SECONDS) * BUCKET_SECONDS
            if metric == "dropped_iterations":
                dropped[bucket] += data["value"]
                continue
            durations[bucket].append(data["value"])
            statuses[bucket][data["tags"].get("status", "0")] += 1

    print(f"{'秒':>5} {'每秒请求':>8} {'成功率':>7} {'p50ms':>7} {'p95ms':>7} {'p99ms':>7} {'dropped':>7}  状态码")
    for bucket in sorted(set(durations) | set(dropped)):
        count = len(durations[bucket])
        ok = statuses[bucket].get("200", 0)
        codes = " ".join(f"{code}:{n}" for code, n in sorted(statuses[bucket].items()))
        print(
            f"{int(bucket - start // BUCKET_SECONDS * BUCKET_SECONDS):>5} "
            f"{count / BUCKET_SECONDS:>8.1f} "
            f"{(ok / count * 100 if count else 0):>6.1f}% "
            f"{percentile(durations[bucket], 50):>7.0f} "
            f"{percentile(durations[bucket], 95):>7.0f} "
            f"{percentile(durations[bucket], 99):>7.0f} "
            f"{int(dropped[bucket]):>7}  {codes}"
        )


if __name__ == "__main__":
    main(sys.argv[1])
