import { describe, expect, it } from "vitest";
import { Chess, DEFAULT_POSITION } from "chess.js";
import {
  Tracker,
  point,
  compress,
  explorerMoves,
  type Snapshot,
} from "../../src/board";
import { preserveLine } from "../../src/history";
import { parseRuntime } from "../../src/runtime";
import {
  allowedPage,
  accepts,
  message,
  pageContext,
  position,
} from "../../src/protocol";
import { dock, score, probability } from "../../src/Overlay";
const snap = (chess: Chess): Snapshot => ({
  placement: chess.fen().split(" ")[0] ?? "",
  bottom: "white",
});
const start = snap(new Chess());
describe("board history", () => {
  it("uses square centers with either color below", () => {
    expect(point("a1", "white")).toEqual({ x: 0.5, y: 7.5 });
    expect(point("e7", "black")).toEqual({ x: 3.5, y: 6.5 });
    expect(point("h8", "black")).toEqual({ x: 0.5, y: 7.5 });
    expect(compress([".....K..", "........"])).toBe("5K2/8");
  });
  it("recovers a fast reply and undo without move-list text", () => {
    const game = new Chess(),
      tracker = new Tracker();
    expect(tracker.update(start, [])?.moves).toEqual([]);
    game.move("e4");
    game.move("c5");
    expect(tracker.update(snap(game), [])?.moves).toEqual(["e2e4", "c7c5"]);
    game.move("Nf3");
    tracker.update(snap(game), []);
    game.undo();
    expect(tracker.update(snap(game), [])?.moves).toEqual(["e2e4", "c7c5"]);
    expect(tracker.update(start, [])?.moves).toEqual([]);
  });
  it("replays real SAN and handles viewing an earlier ply", () => {
    const game = new Chess(),
      tracker = new Tracker();
    const steps = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O"];
    for (const step of steps) game.move(step);
    expect(tracker.update(snap(game), steps)?.moves.at(-1)).toBe("e1g1");
    game.undo();
    expect(tracker.update(snap(game), steps)?.moves).toHaveLength(8);
    expect(
      tracker.update({ ...snap(game), bottom: "black" }, steps)?.bottom,
    ).toBe("black");
  });
  it("reconstructs en passant, both colors, promotion and a fresh game", () => {
    const game = new Chess(),
      tracker = new Tracker();
    for (const step of ["e4", "d5", "e5", "f5", "exf6"]) {
      game.move(step);
      tracker.update(snap(game), []);
    }
    expect(tracker.update(snap(game), [])?.moves.at(-1)).toBe("e5f6");
    const promotion = new Chess("7k/P7/8/8/8/8/8/K7 w - - 0 1");
    expect(tracker.sync(promotion.fen(), snap(promotion))).toBe(true);
    promotion.move("a8=N");
    expect(tracker.update(snap(promotion), [])?.moves).toEqual(["a7a8n"]);
    expect(tracker.update(start, [])?.start).toBe(DEFAULT_POSITION);
  });
  it("does not invent castling rights on an unknown midgame board", () => {
    const game = new Chess("7k/8/6K1/8/8/8/8/R7 b - - 0 1"),
      t = new Tracker();
    expect(t.update(snap(game), [])).toBeNull();
    expect(t.sync(DEFAULT_POSITION, snap(game))).toBe(false);
    expect(t.sync(game.fen(), snap(game))).toBe(true);
    expect(t.update(snap(game), [])?.start).toBe(game.fen());
  });
  it("recovers a saved midgame with no move list and follows a fast reply", () => {
    const game = new Chess(),
      tracker = new Tracker();
    const moves = ["e4", "c5", "Nf3", "d6", "d4", "cxd4"].map(
      (san) => game.move(san).lan,
    );
    expect(tracker.restore({ start: DEFAULT_POSITION, moves })).toBe(true);
    expect(tracker.update(snap(game), [])?.moves).toEqual(moves);
    game.move("Nxd4");
    game.move("Nf6");
    expect(tracker.update(snap(game), [])?.moves).toEqual([
      ...moves,
      "f3d4",
      "g8f6",
    ]);
    expect(tracker.restore({ start: DEFAULT_POSITION, moves: ["a1a8"] })).toBe(
      false,
    );
    expect(tracker.update(snap(game), [])?.moves).toHaveLength(8);
  });
  it("joins a partial score to cached plies and can revisit older moves", () => {
    const game = new Chess(),
      tracker = new Tracker();
    const moves = ["e4", "e5", "Nf3", "Nc6"].map((san) => game.move(san).lan);
    const prefix = { start: DEFAULT_POSITION, moves };
    tracker.restore(prefix);
    const earlier = snap(game);
    const more = ["Bb5", "a6", "Ba4", "Nf6", "O-O"];
    const history = {
      start: DEFAULT_POSITION,
      moves: moves.concat(more.map((san) => game.move(san).lan)),
    };
    expect(tracker.update(snap(game), more, 4)?.moves).toEqual(history.moves);
    expect(tracker.update(earlier, [])?.moves).toEqual(moves);
    expect(tracker.update(snap(game), [])?.moves).toEqual(history.moves);
    expect(preserveLine(history, prefix)).toBe(true);
    expect(preserveLine(prefix, history)).toBe(false);
    expect(preserveLine(history, { ...prefix, moves: ["d2d4"] })).toBe(false);
  });
  it("retains a repetition even if the score sheet is unmounted", () => {
    const game = new Chess(),
      tracker = new Tracker();
    const steps = ["Nf3", "Nf6", "Ng1", "Ng8"];
    steps.forEach((s) => game.move(s));
    expect(tracker.update(snap(game), steps)?.moves).toHaveLength(4);
    expect(tracker.update(snap(game), [])?.moves).toHaveLength(4);
  });
  it("reads only SAN from the opening explorer link", () => {
    expect(
      explorerMoves(
        "/analysis/explorer?moveList=c4+g6+Nc3+f6+Ne7++Kh8+Rh7#&ply=7",
      ),
    ).toEqual(["c4", "g6", "Nc3", "f6", "Ne7", "Kh8", "Rh7"]);
    expect(
      explorerMoves("https://example.com/analysis/explorer?moveList=e4"),
    ).toEqual([]);
    expect(explorerMoves("/analysis/explorer?moveList=e4+garbage")).toEqual([]);
  });
});
describe("private runtime configuration", () => {
  it("accepts only a dedicated extension environment and a loopback port", () => {
    const key = "a".repeat(64);
    const setting = "NEUROCHESS_OPERATOR_KEY=" + key;
    expect(parseRuntime(setting)).toEqual({ key, port: 8080 });
    expect(parseRuntime(setting + "\r\nNEUROCHESS_API_PORT=8081")).toEqual({
      key,
      port: 8081,
    });
    for (const text of [
      setting + "\nEXTRA=x",
      setting + "\nNEUROCHESS_API_PORT=99999",
      setting + "b",
    ]) {
      expect(parseRuntime(text)).toBeNull();
    }
  });
});
describe("isolation", () => {
  const url = "https://www.chess.com/play/computer?bot=1";
  it("restricts routes to computer practice and numeric game records", () => {
    expect(allowedPage(url)).toBe(true);
    expect(allowedPage("https://www.chess.com/play/computer/robot-2")).toBe(
      true,
    );
    for (const u of [
      "http://www.chess.com/play/computer",
      "https://www.chess.com/game/live/123",
      "https://www.chess.com/game/0",
      "https://www.chess.com/game/123/play",
      "https://www.chess.com/game/abc",
      "https://www.chess.com/game/123%2F45",
      "https://www.chess.com.evil.test/game/123",
      "https://someone@www.chess.com/game/123",
      "https://www.chess.com/play/online",
      "https://www.chess.com/play/computers",
      "https://www.chess.com.evil.test/play/computer",
      "https://www.chess.com/analysis",
      "https://www.chess.com/play/computer/../online",
    ])
      expect(allowedPage(u)).toBe(false);
  });
  it("binds game requests to the identifier in the sender's URL", () => {
    const id = "abcd",
      game = "https://www.chess.com/game/123456789012/?ply=2#moves";
    expect(pageContext(game)).toEqual({ kind: "review", id: "123456789012" });
    const sender = { id, url: game, frameId: 0, tab: { id: 43 } };
    const request = {
      type: "analyze" as const,
      position: { ...start, start: DEFAULT_POSITION, moves: [] },
    };
    const review = { ...request, reviewId: "123456789012" };
    const badge = { type: "reviewBadge" as const, waiting: true };
    expect(accepts(badge, sender, id)).toBe(true);
    expect(accepts(badge, { ...sender, url }, id)).toBe(false);
    expect(accepts(badge, { ...sender, frameId: 2 }, id)).toBe(false);
    expect(message.safeParse({ ...badge, tab: 1 }).success).toBe(false);
    expect(message.safeParse(review).success).toBe(true);
    expect(accepts(request, sender, id)).toBe(false);
    expect(accepts(review, sender, id)).toBe(true);
    expect(accepts({ ...review, reviewId: "123" }, sender, id)).toBe(false);
    expect(accepts(review, { ...sender, frameId: 1 }, id)).toBe(false);
    expect(accepts(review, { ...sender, url }, id)).toBe(false);
    expect(accepts({ type: "status" }, sender, id)).toBe(false);
  });
  it("checks the current game after same-document navigation", () => {
    const id = "abcd";
    const sender = {
      id,
      url: "https://www.chess.com/game/123",
      frameId: 0,
      tab: { id: 43, url: "https://www.chess.com/game/456" },
    };
    const request = {
      type: "analyze" as const,
      reviewId: "456",
      position: { ...start, start: DEFAULT_POSITION, moves: [] },
    };
    expect(accepts(request, sender, id)).toBe(true);
    const fromLobby = {
      ...sender,
      url: "https://www.chess.com/play/online?mode=1",
    };
    expect(accepts(request, fromLobby, id)).toBe(true);
    expect(
      accepts(
        request,
        { ...fromLobby, tab: { id: 43, url: fromLobby.url } },
        id,
      ),
    ).toBe(false);
    expect(accepts(request, { ...fromLobby, tab: { id: 43 } }, id)).toBe(false);
    expect(accepts({ ...request, reviewId: "123" }, sender, id)).toBe(false);
    expect(accepts({ type: "loadHistory", reviewId: "456" }, sender, id)).toBe(
      true,
    );
    expect(accepts({ type: "loadHistory", reviewId: "123" }, sender, id)).toBe(
      false,
    );
    expect(accepts({ type: "resume" }, sender, id)).toBe(false);
    expect(accepts(request, { ...sender, frameId: 1 }, id)).toBe(false);
    expect(
      accepts(request, { ...sender, url: "https://example.com/game/456" }, id),
    ).toBe(false);
    const moved = {
      ...sender,
      tab: { id: 43, url: "https://www.chess.com/home" },
    };
    expect(accepts({ ...request, reviewId: "123" }, moved, id)).toBe(false);
  });
  it("never permits a tab to access credentials or change settings", () => {
    const id = "abcd",
      from = { id, url, frameId: 0, tab: { id: 42 } };
    expect(accepts({ type: "disconnect" }, from, id)).toBe(false);
    expect(accepts({ type: "status" }, from, id)).toBe(false);
    expect(
      accepts(
        { type: "status" },
        { id, url: "chrome-extension://abcd/popup.html" },
        id,
      ),
    ).toBe(true);
    expect(accepts({ type: "cancel" }, from, id)).toBe(true);
    expect(accepts({ type: "cancel" }, { ...from, frameId: 1 }, id)).toBe(
      false,
    );
    expect(accepts({ type: "cancel" }, { ...from, id: "fake" }, id)).toBe(
      false,
    );
    expect(
      message.safeParse({ type: "cancel", url: "https://bad" }).success,
    ).toBe(false);
    expect(
      position.safeParse({ ...start, start: DEFAULT_POSITION, moves: ["a9e3"] })
        .success,
    ).toBe(false);
  });
});
describe("layout and interpretation", () => {
  it("keeps the dock within the viewport when the board fills the width", () => {
    for (const [width, height, size] of [
      [320, 568, 320],
      [390, 844, 386],
      [768, 420, 420],
      [1920, 1080, 900],
      [2560, 1440, 1000],
      [280, 280, 280],
    ] as const) {
      const { style } = dock({
        width,
        height,
        size,
        x: (width - size) / 2,
        y: (height - size) / 2,
        left: 0,
        top: 0,
      });
      expect(style.left).toBeGreaterThanOrEqual(0);
      expect(style.left + style.width).toBeLessThanOrEqual(width);
      expect(style.top).toBeGreaterThanOrEqual(0);
    }
  });
  it("keeps small probabilities, forced mates and bounds distinct", () => {
    expect(probability(0.000023)).toBe("<0.1%");
    expect(probability(0.134)).toBe("13.4%");
    expect(score({ mate: -3, cp: null, bound: null })).toBe("−M3");
    expect(score({ mate: null, cp: 45, bound: "lowerbound" })).toBe("≥+0.45");
  });
});
