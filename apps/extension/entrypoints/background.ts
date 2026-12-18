import { defineBackground } from "wxt/utils/define-background";
import { z } from "zod";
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
async function state() {
  const [disk, mem] = await Promise.all([
    chrome.storage.local.get("config"),
    chrome.storage.session.get("auth"),
  ]);
  const config = preferences.safeParse(disk.config).data ?? defaults;
  const session = auth.safeParse(mem.auth).data;
  return {
    config,
    session:
      session && session.port === config.port && Date.now() < session.until
        ? session
        : undefined,
  };
}
function cancelAll() {
  for (const c of calls.values()) c.abort();
  calls.clear();
}
async function report(config: Preferences, until = 0): Promise<Reply> {
  const online = await request(config.port, "ready", "GET")
    .then((v) => z.object({ ready: z.literal(true) }).safeParse(v).success)
    .catch(() => false);
  return {
    kind: "status",
    value: { config, connected: until > Date.now(), online, until },
  };
}

async function handle(m: Message, tab: number): Promise<Reply> {
  if (m.type === "cancel") {
    calls.get(tab)?.abort();
    return { kind: "cancelled" };
  }
  if (m.type === "analyze") {
    calls.get(tab)?.abort();
    const current = new AbortController();
    calls.set(tab, current);
    try {
      const { config, session } = await state();
      if (!session) throw new Problem("login");
      const data = await request(
        config.port,
        "training/position",
        "POST",
        session.token,
        { ...m.position, rating: config.rating, opponent: config.opponent },
        current.signal,
      );
      const parsed = advice.safeParse(data);
      if (
        !parsed.success ||
        parsed.data.fen.split(" ")[0] !== m.position.placement
      )
        throw new Problem("unexpected");
      return { kind: "analysis", value: parsed.data };
    } catch (e) {
      if (
        e instanceof Problem &&
        e.issue === "login" &&
        !current.signal.aborted
      )
        await chrome.storage.session.remove("auth");
      throw e;
    } finally {
      if (calls.get(tab) === current) calls.delete(tab);
    }
  }
  const { config, session } = await state();
  if (m.type === "status") return report(config, session?.until);
  if (m.type === "save" && config.port === m.config.port) {
    cancelAll();
    await chrome.storage.local.set({ config: m.config });
    return report(m.config, session?.until);
  }
  let next: z.infer<typeof auth> | undefined;
  if (m.type === "connect") {
    const result = issued.safeParse(
      await request(m.config.port, "sessions", "POST", m.key, {}),
    );
    if (!result.success) throw new Problem("unexpected");
    if (result.data.role !== "operator") {
      await request(
        m.config.port,
        "sessions",
        "DELETE",
        result.data.token,
      ).catch(() => null);
      throw new Problem("invalid");
    }
    next = {
      port: m.config.port,
      token: result.data.token,
      until: Date.now() + result.data.expires_in * 1000,
    };
  }
  cancelAll();
  await chrome.storage.session.remove("auth");
  if (session)
    await request(session.port, "sessions", "DELETE", session.token).catch(
      () => null,
    );
  const updated = m.type === "disconnect" ? config : m.config;
  await chrome.storage.local.set({ config: updated });
  if (next) await chrome.storage.session.set({ auth: next });
  return report(updated, next?.until);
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
    calls.get(tab)?.abort();
    calls.delete(tab);
  });
});
