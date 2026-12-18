"""Check the practice API with real Stockfish, Maia and ordinary local roles."""
import json
import subprocess
import urllib.error
import urllib.request


def call(path, body=None, expected=200, method="POST"):
    req = urllib.request.Request(
        "http://127.0.0.1:8080/api/v1/" + path,
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
    )
    try:
        result = urllib.request.urlopen(req, timeout=9)
    except urllib.error.HTTPError as error:
        result = error
    with result:
        assert result.status == expected, (path, result.status, result.read()[:150])
        assert result.headers.get("x-request-id")
        if expected == 200:
            return json.load(result)


start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
base = dict(start=start, moves=[], placement=start.split()[0], bottom="white", rating=1500, opponent=1500)
route = "training/position"
token = ""
call(route, base, 401)
for role in ["viewer", "operator"]:
    token = subprocess.check_output(
        ["docker", "compose", "exec", "-T", "neurochess-api", "cat", "/keys/" + role],
        text=True,
    ).strip()
    token = call("sessions", {})["token"]
    if role == "viewer":
        call(route, base, 403)
        call("sessions", expected=204, method="DELETE")

opening = call(route, base)
assert len({m["uci"] for m in opening["choices"]}) == 3 and opening["your_turn"]
assert all(0 <= m["probability"] <= 1 for m in opening["choices"])
assert sum(m["probability"] for m in opening["choices"]) < 1
assert opening["depth"] > 0 and sum(opening["wdl"]) == 1000
print("Start", opening["model"], opening["depth"], opening["choices"])
e4 = dict(base, moves=["e2e4"], placement="rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR")
waiting = call(route, e4)
assert not waiting["your_turn"] and not waiting["choices"]
assert waiting["last_played"]["san"] == "e4"
black = call(route, dict(e4, bottom="black"))
assert black["your_turn"] and len(black["choices"]) == 3 and not black["last_played"]
assert " b KQkq e3 " in black["fen"]
for invalid in [dict(base, moves=["e2e4"]), dict(base, rating=42),
                dict(base, moves=["e2e5"]), dict(base, url="forbidden")]:
    call(route, invalid, 422)
for fen, bottom, count in [
    ("7k/8/6K1/8/8/8/8/8 b - - 0 1", "black", 0),
    ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "black", 0),
    ("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", "black", 0),
    ("7k/8/6K1/8/8/8/8/R7 b - - 0 1", "black", 1),
    ("7k/8/6K1/8/8/8/8/R7 b - - 0 1", "white", 0),
]:
    data = call(route, dict(base, start=fen, bottom=bottom, placement=fen.split()[0]))
    assert len(data["choices"]) == count, data
    print("Side", bottom, "termination", data["terminal"], "choices", count,
          "mate", data["mate"], "cp", data["cp"])
call("sessions", expected=204, method="DELETE")
print("Practice API OK")
