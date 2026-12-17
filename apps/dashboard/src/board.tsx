import { useEffect, useState } from "react";
import { Chessboard } from "react-chessboard";
import { Chess } from "chess.js";
import {
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Flag,
  Search,
  Play,
  ChartNoAxesCombined,
} from "lucide-react";
import {
  api,
  client,
  useAction,
  useRead,
  defaultSetup,
  clock,
  downloadPGN,
  type Setup,
  type Match,
  type Snapshot,
  type Opening,
  type Analysis as Report,
} from "./api";
import {
  Panel,
  Button,
  State,
  Field,
  Empty,
  Item,
  Badge,
  Stat,
  Breakdown,
} from "./ui";
const boardColors = {
  darkSquareStyle: { backgroundColor: "#658b7c" },
  lightSquareStyle: { backgroundColor: "#e4e6d6" },
  boardStyle: { borderRadius: 9, overflow: "hidden" },
};
function Time({ value, go }: { value: number; go: boolean }) {
  const [left, set] = useState(value);
  useEffect(() => {
    set(value);
    if (!go) return;
    const start = performance.now();
    const tick = setInterval(() => {
      const remaining = value - (performance.now() - start);
      set(remaining);
      if (remaining <= 0) {
        clearInterval(tick);
        void client.invalidateQueries({
          predicate: (q) => String(q.queryKey[0]).startsWith("games/"),
        });
      }
    }, 200);
    return () => clearInterval(tick);
  }, [go, value]);
  return (
    <strong className={"time " + (go ? "running" : "")}>{clock(left)}</strong>
  );
}
export function ProfileSelect({
  value,
  change,
}: {
  value: Setup["profile"];
  change: (v: Setup["profile"]) => void;
}) {
  const profiles = useRead<Snapshot[]>("profiles?limit=100");
  const selected =
    profiles.data?.findIndex(
      (p) => JSON.stringify(p.body) === JSON.stringify(value),
    ) ?? -1;
  return (
    <>
      <Field name="Saved profile">
        <select
          value={selected}
          onChange={(e) =>
            change(
              profiles.data?.[+e.target.value]?.body ?? defaultSetup.profile,
            )
          }
        >
          <option value="-1">Custom settings</option>
          {profiles.data?.map((p, i) => (
            <option value={i} key={i}>
              {p.name} · v{p.version}
            </option>
          ))}
        </select>
      </Field>
      <Field name="Playing style">
        <select
          value={value.style}
          onChange={(e) =>
            change({
              ...value,
              style: e.target.value as Setup["profile"]["style"],
            })
          }
        >
          {["Balanced", "Sharp", "Quiet"].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </Field>
      <State q={profiles} />
    </>
  );
}
export function Training({
  id,
  setId,
  review,
}: {
  id: string | null;
  setId: (id: string) => void;
  review: (p: string) => void;
}) {
  const [settings, set] = useState<Setup>(defaultSetup),
    [flip, rotate] = useState(false),
    [selected, select] = useState(""),
    [promotion, promote] = useState(""),
    [notation, write] = useState("");
  const game = useRead<Match>("games/" + id, undefined, !!id);
  const g = game.data;
  function save(m: Match) {
    client.setQueryData(["games/" + m.id], m);
    setId(m.id);
    select("");
    write("");
    promote("");
  }
  const create = useAction(() => api<Match>("games", "POST", settings), save);
  const action = useAction(
    (a: { action: string; uci?: string }) =>
      api<Match>("games/" + id, "POST", { ...a, version: g?.version }),
    save,
  );
  const active = !!g && g.result === "*";
  const canMove = active && !action.isPending && !promotion;
  function move(mv: string) {
    if (!canMove || !g) return false;
    if (mv.length === 4 && g.legal.includes(mv + "q")) {
      promote(mv);
      return false;
    }
    if (!g.legal.includes(mv)) return false;
    action.mutate({ action: "move", uci: mv });
    return true;
  }
  const last = g?.moves.at(-1)?.uci || "";
  const squareStyles: Record<string, React.CSSProperties> = {};
  if (last)
    for (const sq of [last.slice(0, 2), last.slice(2, 4)])
      squareStyles[sq] = { backgroundColor: "#c9ce76" };
  if (selected) {
    squareStyles[selected] = { backgroundColor: "#d9c860" };
    g?.legal
      .filter((m) => m.startsWith(selected))
      .forEach((m) => {
        squareStyles[m.slice(2, 4)] = {
          background: "radial-gradient(circle,#24453e80 20%,transparent 23%)",
        };
      });
  }
  const opponent = (
    <div className="player">
      <i className="piece black" />
      NeuroChess{" "}
      <small>
        {g?.settings.opponent ?? settings.opponent} ·{" "}
        {g?.settings.profile.style ?? settings.profile.style}
      </small>
      <Time
        value={g?.black_ms ?? settings.seconds * 1000}
        go={active && action.isPending}
      />
    </div>
  );
  const white = (
    <div className="player">
      <i className="piece" />
      You <small>White · {g?.settings.rating ?? settings.rating}</small>
      <Time
        value={g?.white_ms ?? settings.seconds * 1000}
        go={active && !action.isPending}
      />
    </div>
  );
  return (
    <div className="board-layout">
      <div className="play-area">
        {flip ? white : opponent}
        <Chessboard
          options={{
            ...boardColors,
            position: g?.fen,
            boardOrientation: flip ? "black" : "white",
            squareStyles,
            allowDragging: canMove,
            canDragPiece: ({ piece }) => piece.pieceType.startsWith("w"),
            onPieceDrop: ({ sourceSquare, targetSquare }) =>
              move(sourceSquare + targetSquare),
            onSquareClick: ({ square }) => {
              if (!canMove) return;
              if (selected && move(selected + square)) return;
              select(g?.legal.some((m) => m.startsWith(square)) ? square : "");
            },
          }}
        />
        {flip ? opponent : white}
        <div className="actions">
          <Button variant="outline" onClick={() => rotate(!flip)}>
            <ArrowRightLeft />
            Flip
          </Button>
          {g && (
            <Button variant="ghost" onClick={() => downloadPGN(g.pgn)}>
              <Download />
              PGN
            </Button>
          )}
          {active && (
            <Button
              variant="destructive"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "resign" })}
            >
              <Flag />
              Resign
            </Button>
          )}
        </div>
      </div>
      <div className="stack">
        {id && <State q={game} />}
        <State q={action} />
        {promotion && (
          <Panel title="Promote pawn">
            <div className="actions">
              {["q", "r", "b", "n"].map((p) => (
                <Button
                  key={p}
                  onClick={() => {
                    action.mutate({ action: "move", uci: promotion + p });
                    promote("");
                  }}
                >
                  {p.toUpperCase()}
                </Button>
              ))}
              <Button variant="ghost" onClick={() => promote("")}>
                Cancel
              </Button>
            </div>
          </Panel>
        )}
        {!active && (
          <Panel title="New game">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <div className="fields">
                {(["rating", "opponent"] as const).map((f) => (
                  <Field
                    key={f}
                    name={f === "rating" ? "Your rating" : "Opponent rating"}
                  >
                    <input
                      required
                      type="number"
                      min={f === "rating" ? 400 : settings.profile.min_rating}
                      max={f === "rating" ? 3000 : settings.profile.max_rating}
                      value={settings[f]}
                      onChange={(e) =>
                        set({ ...settings, [f]: +e.target.value })
                      }
                    />
                  </Field>
                ))}
                <ProfileSelect
                  value={settings.profile}
                  change={(profile) => set({ ...settings, profile })}
                />
                <Field name="Time control">
                  <select
                    value={settings.seconds + "+" + settings.increment}
                    onChange={(e) => {
                      const [seconds, increment] = e.target.value
                        .split("+")
                        .map(Number);
                      set({ ...settings, seconds, increment });
                    }}
                  >
                    {[
                      "60+0",
                      "180+2",
                      "300+0",
                      "300+3",
                      "600+0",
                      "900+10",
                      "1800+0",
                    ].map((a) => (
                      <option value={a} key={a}>
                        {+a.split("+")[0] / 60} min + {a.split("+")[1]} s
                      </option>
                    ))}
                  </select>
                </Field>
                <Field name="Seed">
                  <input
                    type="number"
                    min="0"
                    max="4294967295"
                    value={settings.seed}
                    onChange={(e) =>
                      set({ ...settings, seed: +e.target.value })
                    }
                  />
                </Field>
              </div>
              <State q={create} />
              <Button disabled={create.isPending || (!!id && game.isPending)}>
                <Play />
                Start game
              </Button>
            </form>
          </Panel>
        )}
        {g && (
          <Panel
            title={
              active
                ? action.isPending
                  ? "Thinking…"
                  : g.in_check
                    ? "Check · your move"
                    : "Your move"
                : (g.reason ?? "Game over")
            }
            extra={<Badge>{active ? "Live" : g.result}</Badge>}
          >
            <p>{g.opening || "Starting position"}</p>
            <div className="moves">
              {g.moves.map((m, i) => (
                <span key={i}>
                  {i % 2 === 0 && <small>{i / 2 + 1}.</small>}
                  {m.san}
                </span>
              ))}
            </div>
            {g.last_search && (
              <small>
                Depth {g.last_search.depth ?? "—"} · {g.last_search.elapsed_ms}{" "}
                ms {g.last_search.fallback ? "· fallback" : ""}{" "}
                {g.last_search.timeout ? "· timeout" : ""}
              </small>
            )}
            {active ? (
              <>
                <form
                  className="inline"
                  onSubmit={(e) => {
                    e.preventDefault();
                    move(notation);
                  }}
                >
                  <input
                    placeholder="UCI, e.g. e2e4"
                    aria-label="UCI move"
                    value={notation}
                    onChange={(e) => write(e.target.value)}
                  />
                  <Button disabled={!canMove || !g.legal.includes(notation)}>
                    Move
                  </Button>
                </form>
                <Button
                  variant="outline"
                  disabled={
                    !canMove || (!g.claim && !g.legal.includes(notation))
                  }
                  onClick={() =>
                    action.mutate({
                      action: "claim",
                      uci: g.claim ? undefined : notation,
                    })
                  }
                >
                  Claim draw
                </Button>
              </>
            ) : (
              <Button onClick={() => review(g.pgn)}>
                <ChartNoAxesCombined />
                Analyze game
              </Button>
            )}
          </Panel>
        )}
      </div>
    </div>
  );
}
function Replay({ pgn }: { pgn: string }) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  const [ply, set] = useState(history.length);
  return (
    <>
      <Chessboard
        options={{
          ...boardColors,
          allowDragging: false,
          position: ply ? history[ply - 1]?.after : history[0]?.before,
        }}
      />
      <div className="actions">
        <Button
          variant="outline"
          aria-label="Previous move"
          disabled={!ply}
          onClick={() => set(ply - 1)}
        >
          <ChevronLeft />
        </Button>
        <span>
          {ply} / {history.length} · {history[ply - 1]?.san}
        </span>
        <Button
          variant="outline"
          aria-label="Next move"
          disabled={ply === history.length}
          onClick={() => set(ply + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </>
  );
}
export function Openings() {
  const [q, set] = useState(""),
    [offset, page] = useState(0),
    [choice, choose] = useState<Opening>();
  const list = useRead<Opening[]>(
    "openings?offset=" + offset + "&q=" + encodeURIComponent(q),
  );
  const opening = choice ?? list.data?.[0];
  return (
    <div className="columns">
      <Panel title="Lichess opening book" extra={<Search size={16} />}>
        <input
          aria-label="Search openings"
          placeholder="Search ECO, name or move sequence"
          maxLength={70}
          value={q}
          onChange={(e) => {
            set(e.target.value);
            page(0);
            choose(undefined);
          }}
        />
        <State q={list} />
        <div className="scroll">
          {list.data?.map((o) => (
            <button className="row" key={o.line} onClick={() => choose(o)}>
              <b>{o.eco}</b>
              <span>{o.name}</span>
            </button>
          ))}
        </div>
        {!list.data?.length && !list.isPending && (
          <Empty>No openings matched.</Empty>
        )}
        <div className="actions">
          <Button
            variant="outline"
            disabled={!offset}
            onClick={() => page(offset - 50)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            disabled={list.data?.length !== 50}
            onClick={() => page(offset + 50)}
          >
            Next
          </Button>
        </div>
      </Panel>
      {opening && (
        <Panel title={opening.name}>
          <Replay key={opening.line} pgn={opening.line} />
          <p>{opening.line}</p>
        </Panel>
      )}
    </div>
  );
}
export function Analysis({ initial }: { initial: string }) {
  const [pgn, set] = useState(initial),
    [report, show] = useState<Report>();
  const history = useRead<Report[]>("reports/analysis?limit=10");
  const run = useAction(() => api<Report>("analysis", "POST", { pgn }), show);
  return (
    <div className="stack">
      <div className="columns">
        <Panel title="Completed game">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run.mutate();
            }}
          >
            <textarea
              required
              aria-label="Completed game PGN"
              placeholder="Paste one completed standard game in PGN"
              rows={6}
              value={pgn}
              onChange={(e) => set(e.target.value)}
            />
            <State q={run} />
            <Button disabled={!pgn.trim() || run.isPending}>
              Analyze moves
            </Button>
          </form>
        </Panel>
        <Panel title="Previous reviews">
          <State q={history} />
          {!history.data?.length && (
            <Empty>Completed reviews will appear here.</Empty>
          )}
          <div className="short-scroll">
            {history.data?.map((r) => (
              <button
                className="row"
                key={r.id}
                onClick={() => {
                  show(r);
                  set(r.pgn);
                }}
              >
                <span>
                  {r.opening?.name || "Game review"}
                  <small>{new Date(r.date).toLocaleString()}</small>
                </span>
                <b>{r.rows.length} plies</b>
              </button>
            ))}
          </div>
        </Panel>
      </div>
      {report && (
        <>
          <div className="stats">
            <Stat name="Accuracy" value={report.accuracy.toFixed(1) + "%"} />
            <Stat name="Mean loss" value={report.acpl.toFixed(1) + " cp"} />
            <Stat name="Moves" value={report.rows.length} />
            <Stat name="Classifier" value={report.version} />
          </div>
          <div className="columns">
            <Panel title="Replay">
              <Replay key={report.id} pgn={report.pgn} />
            </Panel>
            <Panel title="Move quality">
              <Breakdown counts={report.counts} />
            </Panel>
          </div>
          <Panel title="Move report">
            <div className="scroll">
              {report.rows.map((r) => (
                <Item
                  key={r.ply}
                  label={r.ply + " · " + r.san + " · " + r.phase}
                >
                  {r.quality.label} · {r.quality.loss_cp} cp · Best {r.best}
                </Item>
              ))}
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
