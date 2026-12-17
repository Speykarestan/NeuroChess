"""Measure real loopback move round trips, including authentication and storage."""

from concurrent.futures import ThreadPoolExecutor
import argparse
import json
import math
import os
import platform
import subprocess
import time
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument("--url", default="http://127.0.0.1:3000/api/v1/")
parser.add_argument("--moves", type=int, default=30)
parser.add_argument("--concurrency", type=int, default=1)
args = parser.parse_args()
if not 1 <= args.concurrency <= 4 or not 1 <= args.moves <= 100 // args.concurrency:
    parser.error("Use 1–4 clients and at most 100 total moves")


def request(path, data=None, token=None):
    req = urllib.request.Request(
        args.url + path,
        data=None if data is None else json.dumps(data).encode(),
        headers={
            "Authorization": "Bearer " + (token or session),
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=10) as response:
        return json.load(response)


def trial(i):
    profile = dict(
        min_rating=400,
        max_rating=3000,
        target_acpl=35,
        style="Balanced",
        preferred_eco="",
        dataset=None,
    )
    settings = dict(
        profile=profile,
        seconds=300,
        increment=3,
        rating=1500,
        opponent=1500,
        seed=42 + i,
    )
    game = request("games", settings)
    rows = []
    for j in range(args.moves):
        if game["result"] != "*":
            game = request("games", settings)
        moves = sorted(game["legal"])
        move = "e2e4" if not game["moves"] else moves[(17 * j + i) % len(moves)]
        start = time.perf_counter()
        game = request(
            "games/" + game["id"],
            dict(action="move", uci=move, version=game["version"]),
        )
        ms = (time.perf_counter() - start) * 1000
        if game["result"] == "*" or len(game["moves"]) % 2 == 0:
            rows.append(dict(http_ms=round(ms, 2), **game["last_search"]))
    if game["result"] == "*":
        request("games/" + game["id"], dict(action="resign", version=game["version"]))
    return rows


def stats(rows, k):
    values = sorted(r[k] for r in rows)
    return {f"p{q}": values[math.ceil(q * len(values) / 100) - 1] for q in (50, 95, 99)}


key = subprocess.check_output(
    ["docker", "compose", "exec", "-T", "neurochess-api", "cat", "/keys/admin"],
    text=True,
).strip()
session = request("sessions", {}, key)["token"]
config = request("config")
model = request("models")
before = request("status")
start = time.perf_counter()
with ThreadPoolExecutor(args.concurrency) as executor:
    rows = [r for group in executor.map(trial, range(args.concurrency)) for r in group]
elapsed = time.perf_counter() - start
after = request("status")
logout = urllib.request.Request(
    args.url + "sessions",
    method="DELETE",
    headers={"Authorization": "Bearer " + session},
)
with urllib.request.urlopen(logout, timeout=10) as response:
    assert response.status == 204
print(
    json.dumps(
        dict(
            host=platform.processor(),
            platform=platform.system(),
            logical_cpus=os.cpu_count(),
            cold_start_ms=after["cold_ms"],
            engine=after["stockfish"],
            config=config,
            model=model,
            concurrency=args.concurrency,
            n=len(rows),
            seconds=elapsed,
            throughput=len(rows) / elapsed,
            http_ms=stats(rows, "http_ms"),
            decision_ms=stats(rows, "elapsed_ms"),
            timeouts=sum(r["timeout"] for r in rows),
            fallbacks=sum(r["fallback"] for r in rows),
            cache_hits=after["cache_hits"] - before["cache_hits"],
            shared_hits=after["redis_hits"] - before["redis_hits"],
            rss_bytes=after["rss"],
            cpu_percent=after["cpu"],
            observations=rows,
        ),
        indent=2,
    )
)
