import { useState, useEffect, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChevronRight, Download, Play, Save } from "lucide-react";
import {
  api,
  useAction,
  useRead,
  profile,
  distribution,
  percentage,
  downloadPGN,
  type Settings,
  type Snapshot,
  type Dataset,
  type Model,
  type Job,
  type Run,
  type Calibration as Result,
} from "./api";
import {
  Button,
  State,
  Field,
  Panel,
  Badge,
  Item,
  Empty,
  Breakdown,
} from "./ui";
import { ProfileSelect } from "./board";
const engine = z
  .object({
    workers: z.number().int().min(1).max(4),
    threads: z.number().int().min(1).max(4),
    hash_mb: z.number().int().min(4).max(256),
    budget_ms: z.number().int().min(50).max(900),
    model: z.string(),
    adaptive: z.boolean(),
    cache_entries: z.number().int().min(32).max(50000),
    ttl_seconds: z.number().int().min(10).max(3600),
  })
  .refine(
    (v) => v.workers * v.threads <= 8 && v.workers * v.hash_mb <= 512,
    "Use at most 8 total threads and 512 MiB of hash.",
  );
const parameters = {
  workers: "Workers · 1–4",
  threads: "Threads per worker · 1–4",
  hash_mb: "Hash per worker · 4–256 MiB",
  budget_ms: "Move budget · 50–900 ms",
  cache_entries: "Local entries · 32–50,000",
  ttl_seconds: "Cache lifetime · 10–3,600 s",
};
export function Config() {
  const settings = useRead<Settings>("config"),
    models = useRead<Model>("models");
  const {
    register,
    reset,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<Settings["config"]>({ resolver: zodResolver(engine) });
  const [version, set] = useState(0);
  useEffect(() => {
    if (settings.data && !isDirty) {
      reset(settings.data.config);
      set(settings.data.version);
    }
  }, [settings.data, reset, isDirty]);
  const save = useAction(
    (config: Settings["config"]) =>
      api<Settings>("config", "PUT", { config, version }),
    (r) => {
      set(r.version);
      reset(r.config);
    },
  );
  return (
    <Panel
      title="Search & prediction"
      extra={<Badge>Version {version || "—"}</Badge>}
    >
      <State q={settings} />
      <State q={models} />
      {settings.data && (
        <form onSubmit={handleSubmit((config) => save.mutate(config))}>
          <div className="fields">
            {(Object.keys(parameters) as (keyof typeof parameters)[]).map(
              (k) => (
                <Field key={k} name={parameters[k]}>
                  <input
                    type="number"
                    {...register(k, { valueAsNumber: true })}
                  />
                  <small>{errors[k]?.message}</small>
                </Field>
              ),
            )}
            <Field name="Maia 2 model">
              <select {...register("model")}>
                {models.data?.available.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </Field>
            <label className="check">
              <input type="checkbox" {...register("adaptive")} />
              Adaptive clock budget
            </label>
          </div>
          <p>
            {errors.root?.message ||
              Object.values(errors)[0]?.message ||
              "A new pool and verified model are loaded before the configuration becomes active."}
          </p>
          <State q={save} success={"Saved version " + version} />
          <Button disabled={!isDirty || save.isPending}>
            <Save />
            Save configuration
          </Button>
        </form>
      )}
    </Panel>
  );
}
export function Models() {
  const q = useRead<Model>("models");
  return (
    <Panel title="Verified policy graph">
      <State q={q} />
      {q.data && (
        <>
          <Item label="Active model">
            {q.data.version} · {q.data.active}
          </Item>
          <Item label="Execution">{q.data.runtime}</Item>
          <Item label="Largest legal probability difference">
            {q.data.max_error.toExponential(3)}
          </Item>
          <Item label="Prepared variants">{q.data.available.join(", ")}</Item>
          <p>ONNX SHA-256</p>
          <code>{q.data.sha256}</code>
          <p>
            Use Engine Configuration to activate a prepared model. To prepare
            both variants set MAIA_MODELS=rapid,blitz and rerun Compose.
          </p>
        </>
      )}
    </Panel>
  );
}
function NumberBox({
  name,
  value,
  onChange,
  min = 0,
  max = 4000,
}: {
  name: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
}) {
  return (
    <Field name={name}>
      <input
        type="number"
        required
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(+e.target.value)}
      />
    </Field>
  );
}
function DataChoice({
  split,
  value,
  change,
}: {
  split: string;
  value?: string | null;
  change: (v: string | null) => void;
}) {
  const jobs = useRead<Job[]>("jobs?limit=100", 15000);
  return (
    <Field
      name={
        split === "training" ? "Empirical data source" : "Held-out blitz sample"
      }
    >
      <select
        required={split === "holdout"}
        value={value || ""}
        onChange={(e) => change(e.target.value || null)}
      >
        <option value="">
          {split === "training"
            ? "Experimental profile"
            : "Select a completed holdout"}
        </option>
        {jobs.data
          ?.filter(
            (j) =>
              j.config.split === split && j.state === "complete" && j.games > 0,
          )
          .map((j) => (
            <option key={j.id} value={j.id}>
              {j.month} · {j.games} games · {j.id.slice(0, 6)}
            </option>
          ))}
      </select>
      <State q={jobs} />
    </Field>
  );
}
export function Profiles({ kind }: { kind: string }) {
  const list = useRead<Snapshot[]>("profiles?limit=100");
  const empty = { kind, version: 0, name: "", body: profile };
  const [draft, set] = useState<Snapshot>(empty),
    p = draft.body;
  const runs = useRead<Result[]>("reports/calibration?limit=5");
  const update = (patch: Partial<typeof profile>) =>
    set({ ...draft, body: { ...p, ...patch } });
  const save = useAction(() => api<Snapshot>("profiles", "POST", draft), set);
  const items = list.data?.filter((i) => i.kind === kind);
  return (
    <div className="columns">
      <Panel
        title={
          draft.version ? "Edit version " + draft.version : "Create profile"
        }
        extra={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              set(empty);
              save.reset();
            }}
          >
            New
          </Button>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field name="Profile name">
            <input
              required
              maxLength={64}
              readOnly={!!draft.version}
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
          </Field>
          <div className="fields">
            <NumberBox
              name="Minimum rating"
              min={400}
              max={p.max_rating}
              value={p.min_rating}
              onChange={(min_rating) => update({ min_rating })}
            />
            <NumberBox
              name="Maximum rating"
              min={p.min_rating}
              max={3000}
              value={p.max_rating}
              onChange={(max_rating) => update({ max_rating })}
            />
            <Field name="Style">
              <select
                value={p.style}
                onChange={(e) =>
                  update({ style: e.target.value as typeof p.style })
                }
              >
                {["Balanced", "Sharp", "Quiet"].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </Field>
            <Field name="Preferred ECO prefix">
              <input
                maxLength={3}
                pattern="[A-E][0-9]{0,2}|^$"
                placeholder="e.g. B90"
                value={p.preferred_eco}
                onChange={(e) =>
                  update({ preferred_eco: e.target.value.toUpperCase() })
                }
              />
            </Field>
          </div>
          <DataChoice
            split="training"
            value={p.dataset}
            change={(dataset) => update({ dataset })}
          />
          <NumberBox
            name={
              p.dataset
                ? "Fallback mean loss (cp)"
                : "Experimental mean loss target (cp)"
            }
            max={1000}
            value={p.target_acpl}
            onChange={(target_acpl) => update({ target_acpl })}
          />
          <State q={save} success="Profile saved" />
          <Button disabled={save.isPending}>
            <Save />
            Save version
          </Button>
        </form>
      </Panel>
      <div className="stack">
        <Panel title="Version history">
          <State q={list} />
          {!items?.length && <Empty>No saved profiles yet.</Empty>}
          {items?.map((v, i) => (
            <button
              key={i}
              className="row"
              onClick={() => {
                set(v);
                save.reset();
              }}
            >
              <span>
                {v.name} · v{v.version}
                <small>
                  {v.body.min_rating}–{v.body.max_rating} ·{" "}
                  {v.body.dataset ? "Empirical" : "Experimental"}
                </small>
              </span>
              <ChevronRight />
            </button>
          ))}
        </Panel>
        {p.dataset && <Empirical id={p.dataset} />}
        <Panel title="Recent calibration">
          <State q={runs} />
          {!runs.data?.length && <Empty>No measured tournaments.</Empty>}
          {runs.data?.map((r) => (
            <Item key={r.id} label={"Input " + r.config.rating}>
              {Math.round(r.estimate)} · {r.games.length} games
            </Item>
          ))}
        </Panel>
      </div>
    </div>
  );
}
const initial: Dataset = {
  month: "2013-01",
  min_rating: 400,
  max_rating: 3000,
  max_games: 5,
  time_control: "any",
  sample_percent: 100,
  split: "training",
};
export function Datasets({ go }: { go: () => void }) {
  const months = useRead<string[]>("datasets");
  const [cfg, set] = useState(initial);
  const queue = useAction(
    () => api("jobs", "POST", { config: cfg, id: crypto.randomUUID() }),
    go,
  );
  return (
    <div className="columns">
      <Panel title="Import Lichess games">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            queue.mutate();
          }}
        >
          <Field name="Monthly archive">
            <select
              value={cfg.month}
              onChange={(e) => set({ ...cfg, month: e.target.value })}
            >
              {(months.data ?? ["2013-01"]).map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
          <State q={months} />
          <div className="fields">
            {(
              [
                "min_rating",
                "max_rating",
                "sample_percent",
                "max_games",
              ] as const
            ).map((k, i) => (
              <NumberBox
                key={k}
                name={
                  [
                    "Minimum rating",
                    "Maximum rating",
                    "Sample (%)",
                    "Game limit",
                  ][i]
                }
                min={i < 2 ? 0 : 1}
                max={[cfg.max_rating, 4000, 100, 100000][i]}
                value={cfg[k]}
                onChange={(n) => set({ ...cfg, [k]: n })}
              />
            ))}
            <Field name="Time control">
              <select
                value={cfg.time_control}
                onChange={(e) => set({ ...cfg, time_control: e.target.value })}
              >
                {["any", "bullet", "blitz", "rapid", "classical"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field name="Partition">
              <select
                value={cfg.split}
                onChange={(e) => set({ ...cfg, split: e.target.value })}
              >
                <option>training</option>
                <option>holdout</option>
              </select>
            </Field>
          </div>
          <State q={queue} />
          <Button disabled={queue.isPending}>
            <Download />
            Download & process
          </Button>
        </form>
      </Panel>
      <Panel title="Before importing">
        <p>
          The full compressed month is downloaded once. Sampling limits the
          games evaluated after verification.
        </p>
        <p>
          Start with January 2013 (17.8 MB). Recent months can require tens of
          gigabytes. Each selected move is evaluated locally by Stockfish.
        </p>
        <p>
          Training and held-out games use disjoint, deterministic partitions.
          Choose blitz for rating calibration.
        </p>
        <Button variant="outline" onClick={go}>
          View processing jobs
        </Button>
      </Panel>
    </div>
  );
}
function Empirical({ id }: { id: string }) {
  const jobs = useRead<Job[]>("jobs?limit=100");
  const j = jobs.data?.find((j) => j.id === id);
  const [phase, setPhase] = useState("all"),
    [band, setBand] = useState("all"),
    [speed, setSpeed] = useState("all");
  if (!j?.summary) return <State q={jobs} />;
  const rows = j.summary.groups;
  const stats = distribution(
    rows.filter(
      (g) =>
        (phase === "all" || g.phase === phase) &&
        (band === "all" || String(g.band) === band) &&
        (speed === "all" || g.speed === speed),
    ),
  );
  const select = (
    title: string,
    values: string[],
    choose: (v: string) => void,
  ) => (
    <Field name={title}>
      <select onChange={(e) => choose(e.target.value)}>
        {["all", ...new Set(values)].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </Field>
  );
  const n = stats.n,
    b = stats.counts.Blunder ?? 0;
  const p = b / n,
    z = 1.96,
    mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n),
    half =
      (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) /
      (1 + (z * z) / n);
  return (
    <Panel title="Measured distribution">
      <div className="fields">
        {select(
          "Phase",
          rows.map((g) => g.phase),
          setPhase,
        )}
        {select(
          "Rating band · 200 points",
          rows.map((g) => String(g.band)),
          setBand,
        )}
        {select(
          "Speed",
          rows.map((g) => g.speed),
          setSpeed,
        )}
      </div>
      <Item label="Moves">{n}</Item>
      <Item label="Mean loss">{stats.acpl?.toFixed(1) ?? "—"} cp</Item>
      <Item label="Accuracy">{stats.accuracy?.toFixed(1) ?? "—"}%</Item>
      {n > 0 && (
        <Item label="Blunders · Wilson 95%">
          {percentage(Math.max(0, mid - half), 1)} –{" "}
          {percentage(Math.min(1, mid + half), 1)}
        </Item>
      )}
      <Breakdown counts={stats.counts} />
      <p>All game results</p>
      {j.summary.results.map((r) => (
        <Item key={r.result} label={r.result}>
          {r.n}
        </Item>
      ))}
    </Panel>
  );
}
export function Jobs() {
  const jobs = useRead<Job[]>("jobs?limit=100", 4000);
  const [selected, select] = useState("");
  const control = useAction(({ id, action }: { id: string; action: string }) =>
    api("jobs/" + id, "POST", { action }),
  );
  return (
    <div className="columns">
      <Panel title="Archive queue">
        <State q={jobs} />
        <State q={control} />
        {jobs.data?.length === 0 && (
          <Empty>Use Datasets to select a month and start an import.</Empty>
        )}
        {jobs.data?.map((j) => (
          <section className="job" key={j.id}>
            <div className="panel-title">
              <b>
                {j.month} · {j.config.split}
              </b>
              <Badge ok={!j.error}>{j.state}</Badge>
            </div>
            <small>
              {j.id.slice(0, 8)} · {(j.bytes / 1e6).toFixed(1)} MB · {j.games} /{" "}
              {j.config.max_games} games · {j.moves} moves
            </small>
            <progress
              max={
                j.state === "downloading" ? j.total || 1 : j.config.max_games
              }
              value={j.state === "downloading" ? j.bytes : j.games}
            />
            {j.error && <p role="alert">{j.error}</p>}
            <div className="actions">
              {(j.state === "complete"
                ? ["statistics"]
                : j.state === "cancelled"
                  ? []
                  : ["paused", "failed"].includes(j.state)
                    ? ["resume", "cancel"]
                    : ["pause", "cancel"]
              ).map((action) => (
                <Button
                  variant="outline"
                  size="sm"
                  key={action}
                  disabled={control.isPending}
                  onClick={() =>
                    action === "statistics"
                      ? select(j.id)
                      : control.mutate({ id: j.id, action })
                  }
                >
                  {action}
                </Button>
              ))}
            </div>
          </section>
        ))}
      </Panel>
      {selected ? (
        <Empirical key={selected} id={selected} />
      ) : (
        <Empty>
          Select a completed job to inspect its measured distribution.
        </Empty>
      )}
    </div>
  );
}
function History<T extends { id: string; date: string }>({
  items,
  detail,
}: {
  items?: T[];
  detail: (r: T) => ReactNode;
}) {
  return (
    <Panel title="Run history">
      {!items?.length && <Empty>No recorded runs.</Empty>}
      {items?.map((r) => (
        <details key={r.id}>
          <summary>{new Date(r.date).toLocaleString()}</summary>
          {detail(r)}
        </details>
      ))}
    </Panel>
  );
}
export function Calibration() {
  const [rating, setRating] = useState(1500),
    [opponent, setOpponent] = useState(1500),
    [games, count] = useState(2),
    [seed, setSeed] = useState(42),
    [holdout, choose] = useState<string | null>(null),
    [p, change] = useState(profile);
  const history = useRead<Result[]>("reports/calibration");
  const run = useAction(() =>
    api<Result>("calibration", "POST", {
      rating,
      opponent,
      games,
      seed,
      holdout,
      profile: p,
    }),
  );
  function result(r: Result) {
    return (
      <>
        <Item label="Estimated simulation rating">
          {Math.round(r.estimate)}
        </Item>
        <Item label="Approximate 95% interval">
          {r.interval.map(Math.round).join(" – ")}
        </Item>
        <Item label="Wins / draws / losses">
          {[r.wins, r.draws, r.losses].join(" / ")}
        </Item>
        <Item label="Score · expected / measured">
          {percentage(r.expected, 1)} / {percentage(r.observed, 1)}
        </Item>
        <p>Held-out human moves</p>
        <Breakdown counts={r.human} />
        <p>Simulated moves</p>
        <Breakdown counts={r.simulated} />
        {r.games.map((g, i) => (
          <Button key={i} variant="ghost" onClick={() => downloadPGN(g)}>
            Game {i + 1} PGN
          </Button>
        ))}
      </>
    );
  }
  return (
    <div className="columns">
      <Panel title="Paired simulation">
        <p>
          Alternating colors against a Maia baseline. Estimates apply only to
          this simulation pool. Use one engine thread.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate();
          }}
        >
          <div className="fields">
            <NumberBox
              name="Player rating"
              min={p.min_rating}
              max={p.max_rating}
              value={rating}
              onChange={setRating}
            />
            <NumberBox
              name="Opponent rating"
              min={400}
              max={3000}
              value={opponent}
              onChange={setOpponent}
            />
            <NumberBox
              name="Games"
              min={1}
              max={12}
              value={games}
              onChange={count}
            />
            <NumberBox
              name="Seed"
              max={1000000}
              value={seed}
              onChange={setSeed}
            />
            <ProfileSelect value={p} change={change} />
          </div>
          <DataChoice split="holdout" value={holdout} change={choose} />
          <State q={run} />
          <Button disabled={!holdout || run.isPending}>
            <Play />
            Run tournament
          </Button>
        </form>
        {run.data && result(run.data)}
      </Panel>
      <div>
        <State q={history} />
        <History items={history.data} detail={result} />
      </div>
    </div>
  );
}
export function Benchmarks() {
  const history = useRead<Run[]>("reports/benchmark");
  const [samples, set] = useState(20);
  const run = useAction(() => api<Run>("benchmarks", "POST", { samples }));
  const result = (r: Run) => (
    <>
      <Item label="P50 / P95 / P99">
        {r.p50} / {r.p95} / {r.p99} ms
      </Item>
      <Item label="Timeouts / fallbacks">
        {r.timeouts} / {r.fallbacks}
      </Item>
      <div className="chart" style={{ height: 190 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={r.samples.map((ms, i) => ({ i: i + 1, ms }))}>
            <XAxis dataKey="i" />
            <YAxis width={40} />
            <Tooltip />
            <Area dataKey="ms" fill="#6ec7a744" stroke="#6ec7a7" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </>
  );
  const r = run.data ?? history.data?.[0];
  return (
    <div className="columns">
      <Panel title="Warm engine latency">
        <p>
          Sequential decisions at 1500 vs 1500. Measures the loaded backend
          without browser or network time.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate();
          }}
        >
          <NumberBox
            name="Decisions"
            min={3}
            max={100}
            value={samples}
            onChange={set}
          />
          <Button disabled={run.isPending}>
            <Play />
            Run benchmark
          </Button>
          <State q={run} />
        </form>
        {r && result(r)}
      </Panel>
      <div>
        <State q={history} />
        <History items={history.data} detail={result} />
      </div>
    </div>
  );
}
