"""Build the policy graph. Only load CSSLab's pinned weights with weights_only."""
import hashlib
import json
import os
from pathlib import Path
import sys
import urllib.request

import chess
import numpy as np
import onnx
import onnxruntime as ort
import torch
from maia2 import model, inference, utils

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else "/models")
ROOT.mkdir(exist_ok=True, parents=True)
WEIGHTS = {
    "rapid": ("1gbC1-c7c0EQOPPAVpGWubezeEW8grVwc", "65aae8465eed5e65df66a24ea7370715579f9e5435098d06fe18bdb1e267e997"),
    "blitz": ("1X-Z4J3PX3MQFJoa8gRt3aL8CIH0PWoyt", "5090d5d0d49dc29787c08d13febbed5b2da81a18c2ddcd8a90070cd3b43c44b2"),
}
CASES = [
    (chess.STARTING_FEN, 1050, 2050),
    ("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1", 1800, 1200),
    ("7k/8/8/3pP3/8/8/8/K7 w - d6 0 1", 1500, 1500),
    ("7k/8/8/8/8/8/p7/7K b - - 0 1", 2000, 1099),
    ("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", 1199, 1900),
]

def digest(path):
    with path.open("rb") as fp:
        return hashlib.file_digest(fp, "sha256").hexdigest()

class Policy(torch.nn.Module):
    def __init__(self, base):
        super().__init__()
        self.base = base

    def forward(self, board, player, opponent):
        return self.base(board, player, opponent)[0]

def export(kind):
    asset, checksum = WEIGHTS[kind]
    graph, manifest = ROOT / f"{kind}.onnx", ROOT / f"{kind}.json"
    if manifest.exists() and graph.exists():
        info = json.loads(manifest.read_text())
        if info.get("source") == checksum and info.get("version") == "0.11.0-v1" and digest(graph) == info["sha256"]:
            print("Already verified", kind)
            return
    pt = ROOT / f"{kind}_model.pt"
    if not pt.exists():
        url = f"https://drive.usercontent.google.com/download?id={asset}&export=download&confirm=t"
        temp = pt.with_suffix(".part")
        with urllib.request.urlopen(url, timeout=180) as src, temp.open("wb") as out:
            while chunk := src.read(1024 * 1024):
                out.write(chunk)
                if out.tell() > 350_000_000:
                    raise ValueError("unexpected weight size")
        if digest(temp) != checksum:
            raise ValueError("invalid CSSLab checkpoint")
        temp.replace(pt)
    if digest(pt) != checksum:
        raise ValueError("incorrect checkpoint hash")
    net = Policy(model.from_pretrained(kind, device="cpu", save_root=str(ROOT))).eval()
    moves = utils.get_all_possible_moves()
    indices = {m: i for i, m in enumerate(moves)}
    temp = graph.with_suffix(".tmp")
    cases = []
    with torch.inference_mode():
        for fen, player, opponent in CASES:
            board, a, b, mask = inference.preprocessing(fen, player, opponent, utils.create_elo_dict(), indices)
            inputs = (board[None], torch.tensor([a]), torch.tensor([b]))
            if not cases:
                torch.onnx.export(net, inputs, str(temp), opset_version=17, dynamo=False,
                                  input_names=["board", "player", "opponent"], output_names=["policy"])
                onnx.checker.check_model(str(temp))
                options = ort.SessionOptions()
                options.intra_op_num_threads = 1
                session = ort.InferenceSession(str(temp), options, providers=["CPUExecutionProvider"])
            ref = net(*inputs)
            actual = session.run(None, dict(zip(["board","player","opponent"], [t.numpy() for t in inputs])))[0]
            error = float(np.max(np.abs(actual - ref.numpy())))
            np.testing.assert_allclose(ref.numpy(), actual, atol=1e-4, rtol=1e-5)
            expected = inference._masked_softmax(ref, mask[None])[0]
            observed = inference._masked_softmax(torch.from_numpy(actual), mask[None])[0]
            if expected.argmax() != observed.argmax():
                raise ValueError("masked top move mismatch")
            probs = {(utils.mirror_move(m) if fen.split()[1] == "b" else m): float(expected[i])
                     for i, m in enumerate(moves) if mask[i]}
            cases.append(dict(fen=fen, player=player, opponent=opponent, probs=probs, max_error=error))
            print(kind, fen, max(probs, key=probs.get), error, flush=True)
    data = dict(kind=kind, version="0.11.0-v1", source=checksum, sha256=digest(temp), moves=moves, cases=cases)
    temp.replace(graph)
    manifest.with_suffix(".new").write_text(json.dumps(data))
    manifest.with_suffix(".new").replace(manifest)

torch.set_num_threads(1)
for variant in os.getenv("MAIA_MODELS","rapid").split(","):
    export(variant.strip())
