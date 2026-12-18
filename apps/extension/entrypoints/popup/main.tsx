import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  send,
  defaults,
  preferences,
  position,
  issues,
  type Status,
  type Message,
} from "../../src/protocol";
import "./style.css";

const stateSchema = z.strictObject({
  present: z.boolean(),
  active: z.boolean(),
  sync: z.boolean(),
  ok: z.literal(true),
});
type BoardState = z.infer<typeof stateSchema>;
async function command(
  type: "inspect" | "toggle" | "sync" | "refresh" | "hide",
  fen?: string,
) {
  const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
  if (!tab?.id) return null;
  try {
    const data = await chrome.tabs.sendMessage(
      tab.id,
      fen ? { type, fen } : { type },
    );
    return stateSchema.safeParse(data).data ?? null;
  } catch {
    return null;
  }
}

function App() {
  const [status, setStatus] = useState<Status>();
  const [board, setBoard] = useState<BoardState | null>(null);
  const [config, setConfig] = useState(defaults);
  const [key, setKey] = useState("");
  const [fen, setFen] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  async function run(m: Message) {
    setBusy(true);
    setMessage("");
    const response = await send(m);
    if (response.kind === "status") {
      setStatus(response.value);
      setConfig(response.value.config);
      setBoard(
        await command(
          m.type === "disconnect"
            ? "hide"
            : m.type === "status"
              ? "inspect"
              : "refresh",
        ),
      );
      if (m.type === "save") setMessage("تنظیمات ذخیره شد.");
    }
    if (response.kind === "error") setMessage(issues[response.error]);
    setBusy(false);
  }
  useEffect(() => {
    void run({ type: "status" });
  }, []);
  const connected = status?.connected && config.port === status.config.port;
  const online = status?.online && config.port === status.config.port;
  const dirty =
    status && JSON.stringify(config) !== JSON.stringify(status.config);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!preferences.safeParse(config).success) {
      setMessage("ریتینگ بین ۴۰۰ تا ۳۰۰۰ و پورت بین ۱۰۲۴ تا ۶۵۵۳۵ باشد.");
      return;
    }
    if (connected) {
      void run({ type: "save", config });
      return;
    }
    const access = key.trim();
    if (!/^[a-f0-9]{64}$/.test(access)) {
      setMessage(issues.invalid);
      return;
    }
    setKey("");
    void run({ type: "connect", key: access, config });
  }
  async function sync() {
    if (!position.shape.start.safeParse(fen.trim()).success) {
      setMessage("هر شش بخش FEN لازم است.");
      return;
    }
    const result = await command("sync", fen.trim());
    if (!result) {
      setMessage("مهره‌های FEN باید دقیقاً با صفحه یکسان باشند.");
      return;
    }
    setFen("");
    setMessage("");
    setBoard(result);
  }
  return (
    <main>
      <header dir="ltr">
        <img width="34" height="34" src="/icon/48.png" alt="" />
        <div>
          <h1>NeuroChess</h1>
          <small>BOT PRACTICE</small>
        </div>
        <button
          className="badge"
          dir="rtl"
          data-online={!!online}
          disabled={busy}
          title="بررسی دوبارهٔ اتصال"
          onClick={() => void run({ type: "status" })}
        >
          <i />
          {busy
            ? "در حال بررسی"
            : !online
              ? "اتصال سرور"
              : connected
                ? "متصل"
                : "سرور آماده"}
        </button>
      </header>
      <section className="lead">
        <div className="headline">
          <h2>راهنمای تمرین</h2>
          <kbd>Ctrl</kbd>
        </div>
        <p>
          برای روشن و خاموش کردن فلش‌ها یک بار بزنید. برای نمایش موقت، کلید را
          نگه دارید.
        </p>
        {board?.present ? (
          <button
            className="primary"
            disabled={!connected || busy || !online}
            onClick={async () => setBoard(await command("toggle"))}
          >
            {board.active ? "پنهان کردن راهنما" : "نمایش روی صفحه"}
          </button>
        ) : (
          <a
            target="_blank"
            rel="noreferrer"
            href="https://www.chess.com/play/computer"
          >
            باز کردن بازی با کامپیوتر ↗
          </a>
        )}
      </section>
      <form onSubmit={submit}>
        <div className="headline">
          <h2>پیش‌بینی حرکت</h2>
          <span className="model" dir="ltr">
            Maia 2
          </span>
        </div>
        <div className="pair">
          {(["rating", "opponent"] as const).map((field) => (
            <label key={field}>
              {field === "rating" ? "ریتینگ شما" : "ریتینگ حریف"}
              <input
                dir="ltr"
                type="number"
                min={400}
                max={3000}
                step={1}
                required
                value={config[field] || ""}
                onChange={(e) =>
                  setConfig({ ...config, [field]: Number(e.target.value) })
                }
              />
            </label>
          ))}
        </div>
        <p className="hint">
          درصد هر حرکت، احتمال انتخاب آن توسط بازیکنی با ریتینگ شماست. امتیاز
          مثبت به نفع سمت پایین است.
        </p>
        {!connected && (
          <label>
            کلید اپراتور
            <input
              data-testid="key"
              dir="ltr"
              type="password"
              placeholder="Operator key"
              required
              maxLength={70}
              value={key}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
        )}
        {(!connected || dirty) && (
          <button className="primary" type="submit" disabled={busy}>
            {connected ? "ذخیرهٔ تغییرات" : "اتصال به سرور محلی"}
          </button>
        )}
        <details>
          <summary>
            تنظیم اتصال {connected ? "و خروج" : "و دریافت کلید"}
          </summary>
          <label>
            پورت API روی 127.0.0.1
            <input
              type="number"
              required
              dir="ltr"
              min={1024}
              max={65535}
              value={config.port || ""}
              onChange={(e) =>
                setConfig({ ...config, port: Number(e.target.value) })
              }
            />
          </label>
          {!connected && (
            <>
              <p>
                در پوشهٔ پروژه اجرا کنید. کلید فقط برای ورود استفاده می‌شود.
              </p>
              <code dir="ltr">
                docker compose exec -T neurochess-api cat /keys/operator
              </code>
            </>
          )}
          {connected && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void run({ type: "disconnect" })}
            >
              خروج از حساب
            </button>
          )}
        </details>
      </form>
      {board?.present && connected && (
        <details open={board.sync}>
          <summary>همگام‌سازی موقعیت با FEN</summary>
          <p>
            اگر تاریخچه در دسترس نیست، FEN همین صفحه را با نوبت و حقوق قلعه وارد
            کنید.
          </p>
          <input
            type="text"
            placeholder="FEN"
            dir="ltr"
            maxLength={128}
            value={fen}
            spellCheck={false}
            onChange={(e) => setFen(e.target.value)}
          />
          <button
            className="secondary"
            disabled={!fen || busy}
            onClick={() => void sync()}
          >
            بررسی و همگام‌سازی
          </button>
        </details>
      )}
      {message && <div role="status">{message}</div>}
      <footer>فقط تمرین با ربات · بدون اجرای خودکار حرکت</footer>
    </main>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
