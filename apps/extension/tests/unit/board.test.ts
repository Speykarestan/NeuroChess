import { describe, expect, it } from "vitest";
import { Chess, DEFAULT_POSITION } from "chess.js";
import { Tracker, point, compress, type Snapshot } from "../../src/board";
import { allowedPage, accepts, message, position } from "../../src/protocol";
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
});
describe("isolation", () => {
  const url = "https://www.chess.com/play/computer?bot=1";
  it("restricts scripts to computer practice", () => {
    expect(allowedPage(url)).toBe(true);
    expect(allowedPage("https://www.chess.com/play/computer/robot-2")).toBe(
      true,
    );
    for (const u of [
      "http://www.chess.com/play/computer",
      "https://www.chess.com/game/live/123",
      "https://www.chess.com/play/online",
      "https://www.chess.com/play/computers",
      "https://www.chess.com.evil.test/play/computer",
      "https://www.chess.com/analysis",
      "https://www.chess.com/play/computer/../online",
    ])
      expect(allowedPage(u)).toBe(false);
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
