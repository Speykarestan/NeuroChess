import { z } from "zod";
import {
  historyLine,
  type HistoryLine,
  type Message,
  type Reply,
} from "./protocol";

const savedGame = historyLine.extend({
  id: z.string().regex(/^[1-9]\d{0,19}$/),
});
const recentGames = z.array(savedGame).max(50);
type HistoryMessage = Extract<Message, { type: "loadHistory" | "saveHistory" }>;

// Keep the full line if a second tab or the replay controls move back in time.
export function preserveLine(
  previous: HistoryLine | undefined,
  next: HistoryLine,
) {
  return (
    previous !== undefined &&
    previous.start === next.start &&
    next.moves.length <= previous.moves.length &&
    next.moves.every((move, index) => previous.moves[index] === move)
  );
}

async function access(m: HistoryMessage, tab: number): Promise<Reply> {
  const id = m.reviewId;
  // Practice has no stable game ID. Isolate that history by tab and browser session.
  const practice = "practice:" + tab;
  const games = id
    ? (recentGames.safeParse((await chrome.storage.local.get("games")).games)
        .data ?? [])
    : [];
  const prior = id
    ? games.find((game) => game.id === id)
    : historyLine.safeParse(
        (await chrome.storage.session.get(practice))[practice],
      ).data;
  if (m.type === "loadHistory") {
    return {
      kind: "history",
      line: prior ? { start: prior.start, moves: prior.moves } : null,
    };
  }
  if (!preserveLine(prior, m.line)) {
    if (id) {
      await chrome.storage.local.set({
        games: [
          { id, ...m.line },
          ...games.filter((game) => game.id !== id),
        ].slice(0, 50),
      });
    } else {
      await chrome.storage.session.set({ [practice]: m.line });
    }
  }
  return { kind: "saved" };
}

let pending = Promise.resolve();
export function historyRequest(m: HistoryMessage, tab: number) {
  // Serialize read-modify-write across tabs, including loads immediately after refresh.
  const result = pending.then(() => access(m, tab));
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function dropPractice(tab: number) {
  pending = pending
    .then(() => chrome.storage.session.remove("practice:" + tab))
    .catch(() => {});
}
