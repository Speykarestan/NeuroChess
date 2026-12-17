"""Exercise a running private installation, without printing bearer keys."""

import argparse
import json
import pathlib
import subprocess
import time
import urllib.request
import urllib.error
import uuid

parser = argparse.ArgumentParser()
parser.add_argument("--url", default="http://127.0.0.1:8080")
parser.add_argument("--keys", type=pathlib.Path)
parser.add_argument("--ingest", action="store_true")
parser.add_argument("--samples", type=int, default=3)
args = parser.parse_args()
base = args.url + "/api/v1/"
token = ""


def key(role):
    if args.keys:
        return (args.keys / role).read_text().strip()
    return subprocess.check_output(
        ["docker", "compose", "exec", "-T", "neurochess-api", "cat", "/keys/" + role],
        text=True,
    ).strip()


def request(path, body=None, method=None, status=200):
    req = urllib.request.Request(
        base + path,
        method=method or ("POST" if body is not None else "GET"),
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
        },
    )
    try:
        res = urllib.request.urlopen(req, timeout=140)
    except urllib.error.HTTPError as error:
        res = error
    payload = res.read()
    assert res.status == status, (path, res.status, payload[:200])
    assert res.headers.get("x-request-id"), path
    return json.loads(payload) if payload else None


def login(role):
    global token
    token = key(role)
    session = request("sessions", {})
    assert session["role"] == role
    token = session["token"]


request("status", status=401)
login("viewer")
request("config", {}, method="PUT", status=403)
request("sessions", method="DELETE", status=204)
request("status", status=401)
login("admin")
print("Authorization OK", flush=True)
profile = dict(
    min_rating=400,
    max_rating=3000,
    target_acpl=35,
    style="Balanced",
    preferred_eco="",
    dataset=None,
)
setup = dict(
    profile=profile, seconds=300, increment=3, rating=1500, opponent=1500, seed=42
)
queued = set()
if args.ingest:
    for split in ("training", "holdout"):
        job = dict(
            id=str(uuid.uuid4()),
            config=dict(
                month="2013-01",
                min_rating=400,
                max_rating=3500,
                time_control="any",
                sample_percent=100,
                max_games=2,
                split=split,
            ),
        )
        request("jobs", job)
        request("jobs", job)
        queued.add(job["id"])
        print("Queued", split, job["id"], flush=True)
request("games", dict(setup, opponent=0), status=422)
game = request("games", setup)
path = "games/" + game["id"]
request(path, dict(action="move", uci="e2e5", version=1), status=422)
durations = []
for i in range(args.samples):
    if game["result"] != "*":
        game = request("games", setup)
        path = "games/" + game["id"]
    mv = "e2e4" if not game["moves"] else game["legal"][(17 * i) % len(game["legal"])]
    before = time.perf_counter()
    game = request(path, dict(action="move", uci=mv, version=game["version"]))
    durations.append(round((time.perf_counter() - before) * 1000, 1))
    print("Round trip", durations[-1], game["last_search"], flush=True)
request(path, dict(action="move", uci="e2e4", version=1), status=409)
if game["result"] == "*":
    game = request(path, dict(action="resign", version=game["version"]))
assert game["result"] != "*"
assert request(path)["pgn"] == game["pgn"]
review = request("analysis", dict(pgn=game["pgn"]))
assert len(review["rows"]) == len(game["moves"])
request("analysis", dict(pgn="1. e4 *"), status=422)
print("Review", len(review["rows"]), review["counts"], flush=True)
print("HTTP milliseconds", durations, flush=True)
if queued:
    deadline = time.monotonic() + 600
    while queued and time.monotonic() < deadline:
        for row in request("jobs"):
            if row["id"] not in queued:
                continue
            assert row["state"] != "failed", row["error"]
            if row["state"] == "complete":
                assert row["games"] == 2 and row["moves"] > 0
                assert sum(r["n"] for r in row["summary"]["groups"]) == row["moves"]
                assert (
                    row["sha256"]
                    == "aa40b3671fa3cf1072eb182892cd90b0e1e003a4a5943492f64b77e7f3fd1635"
                )
                print(
                    "Verified",
                    row["config"]["split"],
                    row["games"],
                    row["moves"],
                    flush=True,
                )
                queued.remove(row["id"])
        if queued:
            time.sleep(3)
    assert not queued, "dataset deadline"
print("Status", request("status"), flush=True)
request("sessions", method="DELETE", status=204)
