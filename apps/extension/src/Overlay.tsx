import type { CSSProperties } from "react";
import type { Advice, Issue } from "./protocol";
import { issues } from "./protocol";
import { point, type Side } from "./board";

const colors = ["#ffcf47", "#52e5cf", "#c7a2ff"];
export type Box = {
  x: number;
  y: number;
  size: number;
  left: number;
  top: number;
  width: number;
  height: number;
};
export type View = {
  bottom: Side;
  advice?: Advice;
  error?: Issue | "sync" | "waiting";
  loading?: boolean;
};
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, hi));
export function dock(b: Box) {
  const available = Math.max(b.x - b.left, b.left + b.width - b.x - b.size);
  const w = Math.min(248, b.width - 12, available - 20);
  const height = Math.min(292, b.height - 12);
  const right = b.x + b.size,
    bottom = b.y + b.size;
  const end = b.left + b.width;
  const leftRoom = b.x - b.left,
    rightRoom = end - right;
  if (w >= 212 && b.height >= 300) {
    return {
      compact: false,
      mini: false,
      style: {
        width: w,
        left: rightRoom >= leftRoom ? right + 10 : b.x - w - 10,
        top: clamp(b.y + 12, b.top + 6, b.top + b.height - height - 6),
      },
    };
  }
  const roomBelow = b.top + b.height - bottom,
    roomAbove = b.y - b.top;
  const strip = Math.min(Math.max(220, b.size), b.width - 12, 450);
  const mini = Math.max(roomBelow, roomAbove) < (strip <= 333 ? 98 : 86);
  const h = mini ? 34 : strip <= 333 ? 90 : 78;
  const y =
    roomBelow >= h + 8
      ? bottom + 6
      : roomAbove >= h + 8
        ? b.y - h - 6
        : roomAbove > roomBelow
          ? b.top + 5
          : b.top + b.height - h - 5;
  return {
    compact: true,
    mini,
    style: {
      width: strip,
      left: clamp(b.x + (b.size - strip) / 2, b.left + 6, end - strip - 6),
      top: clamp(y, b.top + 4, b.top + b.height - h - 4),
    },
  };
}
export function probability(p: number) {
  return p === 0 ? "0%" : p < 0.001 ? "<0.1%" : (100 * p).toFixed(1) + "%";
}
export function score(s: Pick<Advice, "cp" | "mate" | "bound">) {
  const prefix =
    s.bound === "lowerbound" ? "≥" : s.bound === "upperbound" ? "≤" : "";
  if (s.mate !== null)
    return prefix + (s.mate < 0 ? "−" : "+") + "M" + Math.abs(s.mate);
  return s.cp === null
    ? "—"
    : prefix + (s.cp > 0 ? "+" : "") + (s.cp / 100).toFixed(2);
}
function Arrows({
  result,
  bottom,
  box,
}: {
  result: Advice;
  bottom: Side;
  box: Box;
}) {
  if (!result.your_turn || !result.choices.length) return null;
  return (
    <svg
      aria-hidden="true"
      data-nc-arrows=""
      viewBox="0 0 8 8"
      style={{
        position: "fixed",
        left: box.x,
        top: box.y,
        width: box.size,
        height: box.size,
        overflow: "visible",
      }}
    >
      {result.choices
        .map(({ uci }, i) => {
          const a = point(uci.slice(0, 2), bottom),
            b = point(uci.slice(2, 4), bottom);
          const dx = b.x - a.x,
            dy = b.y - a.y,
            len = Math.hypot(dx, dy);
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          const tip = len - 0.105,
            shaft = tip - 0.32;
          const same = result.choices.filter(
            (m) => m.uci.slice(0, 4) === uci.slice(0, 4),
          );
          const offset =
            (same.findIndex((m) => m.uci === uci) - (same.length - 1) / 2) *
            0.34;
          const badge = clamp(len * 0.48, 0.36, len - 0.48);
          return (
            <g
              key={uci}
              data-rank={i + 1}
              data-move={uci}
              transform={`translate(${a.x} ${a.y}) rotate(${angle})`}
            >
              <path
                d={`M .16 0 Q ${len * 0.45} ${offset * 1.6} ${shaft + 0.03} 0`}
                stroke="#101822"
                strokeOpacity=".7"
                fill="none"
                strokeLinecap="round"
                strokeWidth=".158"
              />
              <path
                d={`M .16 0 Q ${len * 0.45} ${offset * 1.6} ${shaft + 0.03} 0`}
                stroke={colors[i]}
                strokeOpacity=".93"
                fill="none"
                strokeLinecap="round"
                strokeWidth=".105"
              />
              <path
                d={`M ${tip} 0 L ${shaft} -.205 L ${shaft + 0.035} 0 L ${shaft} .205 Z`}
                fill={colors[i]}
                stroke="#121820"
                strokeWidth=".026"
                strokeLinejoin="round"
              />
              <g transform={`translate(${badge} ${offset}) rotate(${-angle})`}>
                <circle
                  r=".157"
                  fill="#141b25"
                  stroke={colors[i]}
                  strokeWidth=".028"
                />
                <text
                  y=".067"
                  fontFamily="Arial,sans-serif"
                  fontSize=".198"
                  fontWeight="bold"
                  textAnchor="middle"
                  fill={colors[i]}
                >
                  {i + 1}
                </text>
              </g>
            </g>
          );
        })
        .reverse()}
    </svg>
  );
}
function Balance({ a, bottom }: { a: Advice; bottom: Side }) {
  const draw = a.result === "1/2-1/2";
  const won = a.result === (bottom === "white" ? "1-0" : "0-1");
  const values = a.terminal
    ? draw
      ? [0, 1000, 0]
      : won
        ? [1000, 0, 0]
        : [0, 0, 1000]
    : a.wdl;
  const own = bottom === "white" ? "#f8f8ef" : "#131820",
    other = bottom === "white" ? "#131820" : "#f8f8ef";
  return (
    <div className="balance">
      <strong dir="ltr" data-eval="">
        {a.terminal ? (draw ? "مساوی" : won ? "برد" : "باخت") : score(a)}
      </strong>
      <div className="meter">
        {values && (
          <>
            <i style={{ flex: values[0], background: own }} />
            <i style={{ flex: values[1], background: "#8894a7" }} />
            <i style={{ flex: values[2], background: other }} />
          </>
        )}
      </div>
      <span dir="rtl">{bottom === "white" ? "شما · سفید" : "شما · سیاه"}</span>
    </div>
  );
}
export function Overlay({
  box,
  view,
  review,
}: {
  box: Box;
  view: View;
  review: boolean;
}) {
  const { compact, mini, style } = dock(box);
  const { advice: a, bottom, error } = view;
  const errorText =
    error === "sync"
      ? "تاریخچه کافی نیست. از افزونه FEN را وارد کنید."
      : error === "waiting"
        ? "منتظر بارگذاری تخته…"
        : error
          ? issues[error]
          : null;
  return (
    <>
      {a && <Arrows result={a} bottom={bottom} box={box} />}
      <section
        className={
          mini ? "panel compact mini" : compact ? "panel compact" : "panel"
        }
        style={style as CSSProperties}
        role="status"
        aria-live="polite"
        dir="rtl"
        data-mode={mini ? "mini" : compact ? "compact" : "side"}
      >
        <header>
          <span dir="ltr" className="brand">
            <i /> NeuroChess
          </span>
          <span>
            {review ? "تحلیل بازی" : "تمرین با ربات"}
            {a?.depth ? " · عمق " + a.depth : ""}
          </span>
        </header>
        {!a ? (
          <div className={error ? "feedback warn" : "feedback"}>
            {!error && <i className="pulse" />}
            {errorText ?? "در حال تحلیل موقعیت…"}
          </div>
        ) : (
          <>
            <Balance a={a} bottom={bottom} />
            {a.choices.length ? (
              <>
                <div className="legend">
                  <span>حرکت</span>
                  <span>ارزیابی</span>
                  <span>احتمال انتخاب</span>
                </div>
                <div className="choices">
                  {a.choices.map((move, i) => (
                    <div
                      className="row"
                      dir="ltr"
                      key={move.uci}
                      style={{ "--accent": colors[i] } as CSSProperties}
                    >
                      <span className="rank">{i + 1}</span>
                      <b>{move.san}</b>
                      <span className="eval">{score(move)}</span>
                      <strong>{probability(move.probability)}</strong>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="feedback">
                {a.terminal ? (
                  <>
                    پایان بازی · <b dir="ltr">{a.result}</b>
                    {review && !mini && " · یک حرکت به عقب برگردید"}
                  </>
                ) : review ? (
                  "نوبت حریف در این موقعیت"
                ) : (
                  "نوبت حریف است"
                )}
              </div>
            )}
            <footer>
              {a.last_played ? (
                <span>
                  حرکت شما{" "}
                  <b dir="ltr">
                    {a.last_played.san} ·{" "}
                    {probability(a.last_played.probability)}
                  </b>
                </span>
              ) : (
                <span>پیش‌بینی انتخاب انسان</span>
              )}
              <span dir="ltr">Maia · {a.model}</span>
            </footer>
          </>
        )}
      </section>
    </>
  );
}
