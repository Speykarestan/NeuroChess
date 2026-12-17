"""Check cache invalidation, persistence and monitoring on an isolated local stack.

Publishes the current values as a new version, creates three short games and
restarts the API. This ends every active dashboard session.
"""

import argparse
import base64
import json
import subprocess
import time
import urllib.error
import urllib.request


def key(service, name):
    return subprocess.check_output(
        ["docker", "compose", "exec", "-T", service, "cat", "/keys/" + name],
        text=True,
    ).strip()


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--outage",
    action="store_true",
    help="also interrupt and restore the local Redis service",
)
args = parser.parse_args()
api = "http://127.0.0.1:8080/api/v1/"
admin = key("neurochess-api", "admin")


def fetch(path, body=None, method=None, auth=None, status=200):
    req = urllib.request.Request(
        path if path.startswith("http://") else api + path,
        headers={
            "Authorization": auth or "Bearer " + token,
            "Content-Type": "application/json",
        },
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
    )
    try:
        response = urllib.request.urlopen(req, timeout=40)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        assert response.status == status, (path, response.status)
        if status == 200:
            return json.load(response)


def play(opponent=1500):
    setup = dict(
        profile=dict(
            min_rating=400,
            max_rating=3000,
            target_acpl=35,
            style="Balanced",
            preferred_eco="",
            dataset=None,
        ),
        seconds=300,
        increment=3,
        rating=1500,
        opponent=opponent,
        seed=42,
    )
    game = fetch("games", setup)
    path = "games/" + game["id"]
    game = fetch(path, dict(action="move", uci="e2e4", version=game["version"]))
    assert len(game["moves"]) == 2 and not game["last_search"]["fallback"]
    fetch(path, dict(action="resign", version=game["version"]))
    return fetch("status")


token = fetch("sessions", {}, auth="Bearer " + admin)["token"]
previous = fetch("config")
updated = fetch("config", previous, "PUT")
assert updated["version"] == previous["version"] + 1
assert updated["config"] == previous["config"]
fetch("config", previous, "PUT", status=409)
first = play()
assert first["cache_misses"] and first["redis_hits"] == 0
assert play()["cache_hits"] > first["cache_hits"]
print("Stale write rejected, new policy computed, in-memory cache reused")
subprocess.run(
    ["docker", "compose", "restart", "neurochess-api"], check=True, timeout=90
)
deadline = time.monotonic() + 90
while time.monotonic() < deadline:
    try:
        with urllib.request.urlopen(api + "ready", timeout=3) as response:
            if response.status == 200:
                break
    except (OSError, urllib.error.URLError):
        pass
    time.sleep(1)
else:
    raise TimeoutError("API did not become ready")
fetch("status", status=401)
token = fetch("sessions", {}, auth="Bearer " + admin)["token"]
assert fetch("config") == updated
after = play()
assert after["redis_hits"] >= 1
print(
    "Settings persisted, old session invalidated, policy recovered via Redis",
    "cold start ms",
    after["cold_ms"],
)
if args.outage:
    try:
        subprocess.run(["docker", "compose", "stop", "redis"], check=True, timeout=60)
        assert not fetch("status")["redis"]
        without = play(1742)
        assert without["cache_misses"] > after["cache_misses"] and not without["redis"]
        print("Uncached local inference completed with Redis offline")
    finally:
        subprocess.run(["docker", "compose", "start", "redis"], check=True, timeout=60)
    for attempt in range(30):
        if fetch("status")["redis"]:
            print("Redis recovered")
            break
        time.sleep(1)
    else:
        raise TimeoutError("Redis did not recover")
fetch("sessions", method="DELETE", status=204)

grafana = "http://127.0.0.1:3001/api/"
basic = (
    "Basic "
    + base64.b64encode(("admin:" + key("grafana", "grafana")).encode()).decode()
)
board = fetch(grafana + "dashboards/uid/neurochess", auth=basic)
assert board["dashboard"]["panels"]
assert fetch(grafana + "datasources/uid/nc-prom/health", auth=basic)["status"] == "OK"
for attempt in range(12):
    values = fetch(
        grafana + "datasources/proxy/uid/nc-prom/api/v1/query?query=neurochess_rss",
        auth=basic,
    )["data"]["result"]
    if values and float(values[0]["value"][1]) > 0:
        print(
            "Grafana queried Prometheus successfully, RSS bytes", values[0]["value"][1]
        )
        break
    time.sleep(3)
else:
    raise TimeoutError("No API samples via Grafana")
