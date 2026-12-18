import { defineBackground } from "wxt/utils/define-background";
import { z } from "zod";
import { dropPractice, historyRequest } from "../src/history";
import { parseRuntime, runtimeFile } from "../src/runtime";
import {
  defaults,
  preferences,
  message,
  accepts,
  advice,
  type Issue,
  type Message,
  type Reply,
  type Preferences,
} from "../src/protocol";

const auth = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  port: z.number().int(),
  until: z.number().int(),
});
const issued = z.strictObject({
  token: auth.shape.token,
  role: z.enum(["operator", "viewer", "admin"]),
  expires_in: z.int().positive().max(3600),
});
const calls = new Map<number, AbortController>();
class Problem extends Error {
  constructor(public readonly issue: Issue) {
    super(issue);
  }
}
async function request(
  port: number,
  path: "ready" | "sessions" | "training/position",
  method: "GET" | "POST" | "DELETE",
  token?: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  const cutoff = AbortSignal.timeout(path === "ready" ? 1800 : 4500);
  const controller = new AbortController();
  const abort = () => controller.abort();
  cutoff.addEventListener("abort", abort, { once: true });
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) throw new Problem("cancelled");
    const response = await fetch(
      "http://127.0.0.1:" + port + "/api/v1/" + path,
      {
        method,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: token
          ? {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
            }
          : {},
        signal: controller.signal,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    if (!response.ok)
      throw new Problem(
        response.status === 401 || response.status === 403
          ? path === "sessions"
            ? "invalid"
            : "login"
          : response.status === 422
            ? "mismatch"
            : response.status === 429
              ? "busy"
              : response.status === 504
                ? "timeout"
                : "offline",
      );
    if (response.status === 204) return null;
    const raw = await response.text();
    if (raw.length > 16000) throw new Problem("unexpected");
    return JSON.parse(raw) as unknown;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(
      signal?.aborted
        ? "cancelled"
        : cutoff.aborted
          ? "timeout"
          : e instanceof SyntaxError
            ? "unexpected"
            : "offline",
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    cutoff.removeEventListener("abort", abort);
  }
}
type Session = z.infer<typeof auth>;
async function localKey(port: number) {
  try {
    const response = await fetch(chrome.runtime.getURL(runtimeFile), {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    if (!response.ok) return;
    const settings = parseRuntime(await response.text());
    if (settings?.port === port && settings.key) return settings.key;
  } catch {
    // The distributed ZIP has no local credentials. Manual login still works.
  }
}
async function revoke(session: Session) {
  await request(session.port, "sessions", "DELETE", session.token).catch(
    () => null,
  );
}
async function exchange(port: number, key: string): Promise<Session> {
  const result = issued.safeParse(
    await request(port, "sessions", "POST", key, {}),
  );
  if (!result.success) throw new Problem("unexpected");
  const session = {
    port,
    token: result.data.token,
    until: Date.now() + result.data.expires_in * 1000,
  };
  if (result.data.role !== "operator") {
    await revoke(session);
    throw new Problem("invalid");
  }
  return session;
}
async function state() {
  const [disk, mem] = await Promise.all([
    chrome.storage.local.get(["config", "paused"]),
    chrome.storage.session.get("auth"),
  ]);
  const config = preferences.safeParse(disk.config).data ?? defaults;
  const session = auth.safeParse(mem.auth).data;
  return {
    config,
    paused: disk.paused === true,
    session:
      session && session.port === config.port && Date.now() < session.until
        ? session
        : undefined,
  };
}
// One key exchange at a time, even when several tabs need a new session.
let authQueue = Promise.resolve();
function serialized<T>(task: () => Promise<T>) {
  const result = authQueue.then(task);
  authQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}
async function acquire(rejected?: string, resume = false) {
  const info = await state();
  if (info.session && info.session.token === rejected) {
    await chrome.storage.session.remove("auth");
    info.session = undefined;
  }
  if (!info.session && (resume || !info.paused)) {
    const key = await localKey(info.config.port);
    if (key) {
      info.session = await exchange(info.config.port, key);
      await chrome.storage.session.set({ auth: info.session });
      if (resume) await chrome.storage.local.remove("paused");
    } else if (resume) throw new Problem("login");
  }
  return info;
}
function cancelAll() {
  for (const c of calls.values()) c.abort();
  calls.clear();
}
async function report(config: Preferences, until = 0): Promise<Reply> {
  const [online, key] = await Promise.all([
    request(config.port, "ready", "GET")
      .then((v) => z.object({ ready: z.literal(true) }).safeParse(v).success)
      .catch(() => false),
    localKey(config.port),
  ]);
  return {
    kind: "status",
    value: {
      config,
      connected: until > Date.now(),
      online,
      until,
      localKey: !!key,
    },
  };
}

type PopupMessage = Extract<
  Message,
  { type: "status" | "resume" | "save" | "connect" | "disconnect" }
>;
async function configure(m: PopupMessage): Promise<Reply> {
  if (m.type === "status" || m.type === "resume") {
    const info =
      m.type === "resume"
        ? await acquire(undefined, true)
        : await acquire().catch(state);
    return report(info.config, info.session?.until);
  }
  const { config, session } = await state();
  if (m.type === "save" && config.port === m.config.port) {
    cancelAll();
    await chrome.storage.local.set({ config: m.config });
    return report(m.config, session?.until);
  }
  const next =
    m.type === "connect" ? await exchange(m.config.port, m.key) : undefined;
  cancelAll();
  await chrome.storage.session.remove("auth");
  if (session) await revoke(session);
  const updated = m.type === "disconnect" ? config : m.config;
  await chrome.storage.local.set({
    config: updated,
    paused: m.type === "disconnect",
  });
  if (next) await chrome.storage.session.set({ auth: next });
  return report(updated, next?.until);
}

async function analyze(
  m: Extract<Message, { type: "analyze" }>,
  signal: AbortSignal,
) {
  let rejected: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { config, session } = await serialized(() => {
      if (signal.aborted) throw new Problem("cancelled");
      return acquire(rejected);
    });
    if (!session) throw new Problem("login");
    try {
      const data = await request(
        config.port,
        "training/position",
        "POST",
        session.token,
        { ...m.position, rating: config.rating, opponent: config.opponent },
        signal,
      );
      const parsed = advice.safeParse(data);
      if (
        !parsed.success ||
        parsed.data.fen.split(" ")[0] !== m.position.placement
      )
        throw new Problem("unexpected");
      return parsed.data;
    } catch (e) {
      if (!(e instanceof Problem) || e.issue !== "login" || signal.aborted)
        throw e;
      // The API can restart before the browser token expires. Retry once.
      rejected = session.token;
    }
  }
  await serialized(async () => {
    if ((await state()).session?.token === rejected)
      await chrome.storage.session.remove("auth");
  });
  throw new Problem("login");
}

async function handle(m: Message, tab: number): Promise<Reply> {
  if (m.type === "saveHistory" || m.type === "loadHistory")
    return historyRequest(m, tab);
  if (m.type === "reviewBadge") {
    await chrome.action.setBadgeText({
      tabId: tab,
      text: m.waiting ? "…" : "",
    });
    return { kind: "badge" };
  }
  if (m.type === "cancel") {
    calls.get(tab)?.abort();
    return { kind: "cancelled" };
  }
  if (m.type !== "analyze") return serialized(() => configure(m));
  calls.get(tab)?.abort();
  const current = new AbortController();
  calls.set(tab, current);
  try {
    return { kind: "analysis", value: await analyze(m, current.signal) };
  } finally {
    if (calls.get(tab) === current) calls.delete(tab);
  }
}

export default defineBackground(() => {
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    const checked = message.safeParse(raw);
    if (!checked.success || !accepts(checked.data, sender, chrome.runtime.id)) {
      respond({ kind: "error", error: "denied" });
      return false;
    }
    void handle(checked.data, sender.tab?.id ?? -1)
      .then(respond)
      .catch((e) =>
        respond({
          kind: "error",
          error: e instanceof Problem ? e.issue : "unexpected",
        }),
      );
    return true;
  });
  chrome.tabs.onRemoved.addListener((tab) => {
    dropPractice(tab);
    calls.get(tab)?.abort();
    calls.delete(tab);
  });
});
