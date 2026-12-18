import { z } from "zod";

export const matches = [
  "https://www.chess.com/play/computer",
  "https://www.chess.com/play/computer?*",
  "https://www.chess.com/play/computer/*",
  "https://www.chess.com/game/*"
];
export function allowedPage(url?: string) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (
      u.origin === "https://www.chess.com" &&
      !u.username &&
      !u.password &&
      /^\/play\/computer(?:\/[a-zA-Z0-9_-]+)?\/?$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

const rating = z.number().int().min(400).max(3000);
const port = z.number().int().min(1024).max(65535);
const uci = z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
const side = z.enum(["white", "black"]);
export const preferences = z.strictObject({ rating, opponent: rating, port });
export type Preferences = z.infer<typeof preferences>;
export const defaults: Preferences = {
  rating: 1500,
  opponent: 1500,
  port: 8080,
};
export const position = z.strictObject({
  start: z
    .string()
    .min(15)
    .max(128)
    .regex(/^[prnbqkPRNBQK1-8/]+ [wb] [KQkq-]+ (?:[a-h][36]|-) \d+ \d+$/),
  moves: z.array(uci).max(512),
  placement: z
    .string()
    .max(71)
    .regex(/^(?:[prnbqkPRNBQK1-8]+\/){7}[prnbqkPRNBQK1-8]+$/),
  bottom: side,
});
export type Position = z.infer<typeof position>;
const scored = {
  cp: z.number().int().min(-30000).max(30000).nullable(),
  mate: z.number().int().nullable(),
  bound: z.enum(["lowerbound", "upperbound"]).nullable(),
};
const move = {
  san: z.string().min(1).max(16),
  probability: z.number().min(0).max(1.000001),
};
export const advice = z.strictObject({
  ...scored,
  fen: z.string().max(128),
  your_turn: z.boolean(),
  terminal: z.string().max(48).nullable(),
  result: z.enum(["1-0", "0-1", "1/2-1/2", "*"]),
  wdl: z
    .tuple([
      z.int().min(0).max(1000),
      z.int().min(0).max(1000),
      z.int().min(0).max(1000),
    ])
    .nullable(),
  choices: z.array(z.strictObject({ ...scored, ...move, uci })).max(3),
  depth: z.number().int().nonnegative().nullable(),
  model: z.enum(["rapid", "blitz"]),
  last_played: z.strictObject(move).nullable(),
  version: z.int().nonnegative(),
});
export type Advice = z.infer<typeof advice>;
export const message = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("status") }),
  z.strictObject({
    type: z.literal("connect"),
    config: preferences,
    key: z.string().regex(/^[\da-f]{64}$/),
  }),
  z.strictObject({ type: z.literal("save"), config: preferences }),
  z.strictObject({ type: z.literal("disconnect") }),
  z.strictObject({ type: z.literal("analyze"), position }),
  z.strictObject({ type: z.literal("cancel") }),
]);
export type Message = z.infer<typeof message>;
export const status = z.strictObject({
  connected: z.boolean(),
  online: z.boolean(),
  config: preferences,
  until: z.int(),
});
export type Status = z.infer<typeof status>;
export const issues = {
  login: "از پنجرهٔ افزونه با کلید اپراتور وارد شوید.",
  invalid: "کلید معتبر نیست یا دسترسی اپراتور ندارد.",
  offline: "سرور محلی در دسترس نیست. اتصال را بررسی کنید.",
  timeout: "زمان تحلیل تمام شد. دوباره تلاش کنید.",
  busy: "موتور مشغول است. کمی بعد دوباره امتحان کنید.",
  mismatch: "وضعیت مهره‌ها با تاریخچه سازگار نیست.",
  unexpected: "پاسخ سرور معتبر نیست.",
  cancelled: "تحلیل متوقف شد.",
  denied: "این صفحه برای تمرین با کامپیوتر نیست.",
  stale: "افزونه به‌روزرسانی شده است. صفحه را تازه کنید.",
} as const;
export type Issue = keyof typeof issues;
export const reply = z.union([
  z.strictObject({ kind: z.literal("status"), value: status }),
  z.strictObject({ kind: z.literal("analysis"), value: advice }),
  z.strictObject({
    kind: z.literal("error"),
    error: z.enum(Object.keys(issues) as Issue[]),
  }),
  z.strictObject({ kind: z.literal("cancelled") }),
]);
export type Reply = z.infer<typeof reply>;
export async function send(m: Message): Promise<Reply> {
  try {
    const result = reply.safeParse(await chrome.runtime.sendMessage(m));
    return result.success
      ? result.data
      : { kind: "error", error: "unexpected" };
  } catch {
    return { kind: "error", error: "stale" };
  }
}
export function accepts(
  m: Message,
  from: { id?: string; url?: string; frameId?: number; tab?: { id?: number } },
  extensionId: string,
) {
  if (from.id !== extensionId) return false;
  if (m.type === "analyze" || m.type === "cancel")
    return (
      from.frameId === 0 &&
      typeof from.tab?.id === "number" &&
      allowedPage(from.url)
    );
  return from.url === "chrome-extension://" + extensionId + "/popup.html";
}
