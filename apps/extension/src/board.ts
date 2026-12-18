import { Chess, DEFAULT_POSITION, type Square } from "chess.js";
import { position, type Position } from "./protocol";
export const selector = "wc-chess-board#board-play-computer";
export const listSelector =
  'wc-simple-move-list[board-id="board-play-computer"]';
export type Side = Position["bottom"];
export type Snapshot = { placement: string; bottom: Side; fen?: string };
const ranks = "87654321";
const files = "abcdefgh";
const startPlacement = DEFAULT_POSITION.split(" ")[0];

export function point(square: string, bottom: Side) {
  let x = files.indexOf(square.charAt(0)),
    y = ranks.indexOf(square.charAt(1));
  if (bottom === "black") {
    x = 7 - x;
    y = 7 - y;
  }
  return { x: x + 0.5, y: y + 0.5 };
}

export function compress(rows: string[]) {
  return rows
    .map((row) => row.replace(/\.{1,8}/g, (run) => String(run.length)))
    .join("/");
}
function expanded(board: string) {
  return board.replace(/[1-8]/g, (n) => ".".repeat(Number(n))).split("/");
}

export function readBoard(board: HTMLElement): Snapshot | null {
  const box = board.getBoundingClientRect();
  if (
    box.width < 60 ||
    box.height < 60 ||
    Math.abs(box.width / box.height - 1) > 0.05 ||
    !board.isConnected ||
    !board.getClientRects().length ||
    getComputedStyle(board).visibility !== "visible"
  )
    return null;
  if (
    board.querySelector(
      ".dragging,.piece.ghost,.piece.animating,.promotion-window,.promotion-piece,.promotion-menu",
    )
  )
    return null;
  const cells = Array.from({ length: 8 }, () => Array<string>(8).fill("."));
  let white = 0,
    black = 0,
    orientation = 0;
  const pieces = board.querySelectorAll<HTMLElement>(".piece");
  if (pieces.length < 2 || pieces.length > 32) return null;
  for (const piece of pieces) {
    const type = [...piece.classList].find((s) => /^[wb][kqrbnp]$/.test(s));
    const sq = [...piece.classList].find((s) => /^square-[1-8][1-8]$/.test(s));
    if (!type || !sq) return null;
    const col = Number(sq[7]) - 1,
      row = 8 - Number(sq[8]);
    const rank = cells[row];
    if (!rank || rank[col] !== ".") return null;
    if (type === "wk") white++;
    if (type === "bk") black++;
    rank[col] = type[0] === "w" ? type.charAt(1).toUpperCase() : type.charAt(1);
    // Piece centers continue to work when coordinate labels are hidden.
    const r = piece.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const x = ((r.left + r.width / 2 - box.left) * 8) / box.width;
      const y = ((r.top + r.height / 2 - box.top) * 8) / box.height;
      if (Math.hypot(x - col - 0.5, y - row - 0.5) < 0.4) orientation++;
      if (Math.hypot(x + col - 7.5, y + row - 7.5) < 0.4) orientation--;
    }
  }
  if (white !== 1 || black !== 1) return null;
  const top = board.querySelector("svg.coordinates text")?.textContent?.trim();
  const flipped =
    board.classList.contains("flipped") ||
    board.getAttribute("orientation") === "black";
  if (
    !flipped &&
    !orientation &&
    top !== "1" &&
    top !== "8" &&
    board.getAttribute("orientation") !== "white"
  )
    return null;
  const bottom: Side =
    flipped || orientation < 0 || (!orientation && top === "1")
      ? "black"
      : "white";
  const placement = compress(cells.map((r) => r.join("")));
  return {
    placement,
    bottom,
    fen: board.dataset.fen ?? board.getAttribute("fen") ?? undefined,
  };
}

function nodeText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (
    !(node instanceof Element) ||
    node.matches(
      ".clock,.timestamp,.time,.annotation,.comment,.eval,.move-number",
    )
  )
    return "";
  const icon =
    node.getAttribute("data-figurine") || node.getAttribute("data-piece");
  if (icon && /^[kqrbn]$/i.test(icon)) return icon.toUpperCase();
  return [...node.childNodes].map(nodeText).join("");
}
const symbol: Record<string, string> = {
  "♔": "K",
  "♚": "K",
  "♕": "Q",
  "♛": "Q",
  "♖": "R",
  "♜": "R",
  "♗": "B",
  "♝": "B",
  "♘": "N",
  "♞": "N",
};
export function notation(list: Element | null): string[] {
  if (!list) return [];
  for (const query of [
    "[data-ply]",
    "[data-uci]",
    ".node",
    ".move-text",
    ".move .white,.move .black",
  ]) {
    const nodes = list.querySelectorAll(query);
    if (nodes.length === 0) continue;
    if (nodes.length > 512) return [];
    return [...nodes].map((node) => {
      const piece = node.querySelector(".move-text") ?? node;
      return (
        node.getAttribute("data-uci") ||
        node.getAttribute("data-san") ||
        nodeText(piece)
      )
        .replace(/[♔♚♕♛♖♜♗♝♘♞]/g, (c) => symbol[c] ?? c)
        .replace(/\s|[!?]/g, "")
        .replace(/^\d+\.+/, "")
        .replace(/0/g, "O")
        .slice(0, 20);
    });
  }
  return [];
}

function field(game: Chess) {
  return game.fen().split(" ")[0] ?? "";
}
type Line = { start: string; moves: string[]; game: Chess };
function initial(start = DEFAULT_POSITION): Line {
  return { start, moves: [], game: new Chess(start) };
}
function apply(line: Line, token: string) {
  const move = line.game.move(token);
  line.moves.push(move.lan);
}
function replay(steps: string[], target: string): Line | null {
  const line = initial();
  let at = target === startPlacement ? 0 : -1;
  for (const token of steps) {
    try {
      apply(line, token);
    } catch {
      break;
    }
    if (field(line.game) === target) at = line.moves.length;
  }
  if (at < 0) return null;
  while (line.moves.length > at) {
    line.game.undo();
    line.moves.pop();
  }
  return line;
}
function advance(line: Line, target: string): boolean {
  const candidates = line.game.moves({ verbose: true });
  const direct = candidates.find((m) => m.after.split(" ")[0] === target);
  if (direct) {
    apply(line, direct.lan);
    return true;
  }
  // A fast bot may answer within the same animation frame. Only try first
  // moves whose origin changed, and reject ambiguous two-ply paths.
  const final = expanded(target);
  let found: string[] | undefined;
  for (const m of candidates) {
    const was = line.game.get(m.from as Square);
    if (!was) continue;
    const piece = was.color === "w" ? was.type.toUpperCase() : was.type;
    if (
      final[ranks.indexOf(m.from.charAt(1))]?.[
        files.indexOf(m.from.charAt(0))
      ] === piece
    )
      continue;
    const after = new Chess(m.after);
    for (const reply of after.moves({ verbose: true })) {
      if (reply.after.split(" ")[0] !== target) continue;
      if (found || line.moves.length >= 511) return false;
      found = [m.lan, reply.lan];
    }
  }
  if (!found) return false;
  for (const move of found) apply(line, move);
  return true;
}

export class Tracker {
  private line = initial();
  private lastNotation = "";
  private previous: Position[] = [];
  private snapshot(bottom: Side): Position {
    const { start, moves, game } = this.line;
    return { start, moves: moves.slice(), placement: field(game), bottom };
  }
  reset() {
    this.line = initial();
    this.lastNotation = "";
    this.previous = [];
  }
  sync(fen: string, snap: Snapshot) {
    const start = fen.trim();
    if (!position.shape.start.safeParse(start).success) return false;
    try {
      const line = initial(start);
      if (field(line.game) !== snap.placement) return false;
      this.reset();
      this.line = line;
      return true;
    } catch {
      return false;
    }
  }
  update(snap: Snapshot, steps: string[]): Position | null {
    const { placement: target, bottom } = snap;
    const notationKey = steps.join(" ");
    const changed = notationKey !== this.lastNotation;
    if (steps.length && (changed || field(this.line.game) !== target)) {
      const rebuilt = replay(steps, target);
      if (rebuilt && (rebuilt.moves.length || target === startPlacement)) {
        this.line = rebuilt;
        this.lastNotation = notationKey;
        return this.snapshot(bottom);
      }
    }
    if (field(this.line.game) === target) {
      if (target === startPlacement && changed && !steps.length) this.reset();
      return this.snapshot(bottom);
    }
    if (this.line.moves.length < 512) {
      const before = this.snapshot(bottom);
      if (advance(this.line, target) && this.line.moves.length <= 512) {
        this.previous.push(before);
        if (this.previous.length > 32) this.previous.shift();
        this.lastNotation = notationKey;
        return this.snapshot(bottom);
      }
    }
    if (target === startPlacement) {
      this.reset();
      return this.snapshot(bottom);
    }
    if (snap.fen && this.sync(snap.fen, snap)) return this.snapshot(bottom);
    const prior = this.previous.findLast((p) => p.placement === target);
    if (prior) {
      const restored = initial(prior.start);
      for (const token of prior.moves) apply(restored, token);
      this.line = restored;
      return this.snapshot(bottom);
    }
    return null;
  }
}
