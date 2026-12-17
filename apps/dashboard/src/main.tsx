import { useState, useEffect, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  BookOpen,
  BrainCircuit,
  ChartNoAxesCombined,
  ChessKnight,
  Cpu,
  Database,
  FlaskConical,
  Gauge,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  PanelLeftClose,
  Settings2,
  SlidersHorizontal,
  Swords,
  UserRoundCog,
  X,
  ArrowRight,
  ArrowUpRight,
  KeyRound,
  Layers3,
} from "lucide-react";
import {
  api,
  client,
  clearSession,
  readSession,
  useRead,
  useAction,
  percentage,
  type Session,
  type Status,
  type Recent,
} from "./api";
import {
  Button,
  Badge,
  Panel,
  Stat,
  Item,
  Logo,
  State,
  Empty,
  Field,
} from "./ui";
import { Training, Analysis, Openings } from "./board";
import {
  Config,
  Profiles,
  Datasets,
  Jobs,
  Models,
  Calibration,
  Benchmarks,
} from "./lab";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./theme.css";
const pages = [
  ["Overview", LayoutDashboard],
  ["Training Board", Swords],
  ["Move Analysis", ChartNoAxesCombined],
  ["Opening Explorer", BookOpen],
  ["Engine Configuration", SlidersHorizontal],
  ["Behavior Profiles", UserRoundCog],
  ["Rating Profiles", BarChart3],
  ["Models", BrainCircuit],
  ["Datasets", Database],
  ["Processing Jobs", ListChecks],
  ["Calibration", FlaskConical],
  ["Benchmarks", Gauge],
  ["System Health", Activity],
  ["Settings", Settings2],
] as const;
const groups: Record<number, string> = {
  0: "Play & review",
  4: "Opponent",
  8: "Research",
  12: "Workspace",
};
type Go = (n: number) => void;
function SignIn({ done }: { done: (s: Session) => void }) {
  const login = useAction(
    (key: string) => api<Session>("sessions", "POST", undefined, key),
    (s) => {
      sessionStorage.setItem("nc-session", JSON.stringify(s));
      done(s);
    },
  );
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    login.mutate(String(new FormData(e.currentTarget).get("key")).trim());
  }
  return (
    <div className="signin">
      <section>
        <Logo />
        <div className="key">
          <KeyRound size={25} />
        </div>
        <h1>Open your workspace</h1>
        <p>Connect to the local training server with a role key.</p>
        <form onSubmit={submit}>
          <Field name="Access key">
            <input
              autoFocus
              autoComplete="off"
              type="password"
              name="key"
              required
              placeholder="Paste your local key"
            />
          </Field>
          <State q={login} />
          <Button disabled={login.isPending}>
            Connect <ArrowRight />
          </Button>
        </form>
        <details>
          <summary>Where is my key?</summary>
          <p>
            Run this in the repository terminal and keep the result private.
          </p>
          <code>docker compose exec neurochess-api cat /keys/admin</code>
        </details>
      </section>
    </div>
  );
}
function Overview({
  s,
  go,
  resume,
}: {
  s: Status;
  go: Go;
  resume: (id: string) => void;
}) {
  const recent = useRead<Recent[]>("games?limit=5");
  return (
    <>
      <div className="welcome">
        <div>
          <div className="eyebrow">INDEPENDENT PRACTICE</div>
          <h2>Play a human-style opponent</h2>
          <p>
            Choose a rating, style and clock. Review every move after the game.
          </p>
          <Button onClick={() => go(1)}>
            Open training board <ArrowRight />
          </Button>
        </div>
        <div className="motif" aria-hidden>
          <ChessKnight size={144} strokeWidth={1.3} />
        </div>
      </div>
      <div className="stats">
        <Stat
          name="HTTP P95"
          value={s.p95 == null ? "—" : s.p95 + " ms"}
          detail={"P50 " + (s.p50 ?? "—") + " · P99 " + (s.p99 ?? "—") + " ms"}
        />
        <Stat
          name="Engine workers"
          value={s.healthy + " / " + s.workers}
          detail={s.active + " busy · " + s.queue + " waiting"}
        />
        <Stat
          name="Processed games"
          value={s.games.toLocaleString()}
          detail={s.jobs + " active jobs"}
        />
        <Stat
          name="Local cache hits"
          value={percentage(s.cache_hits, s.cache_hits + s.cache_misses)}
          detail={s.cache_hits + " hits · " + s.cache_misses + " misses"}
        />
      </div>
      <div className="columns">
        <Panel
          title="Recent training"
          extra={
            <Button size="sm" variant="ghost" onClick={() => go(1)}>
              Board <ArrowUpRight />
            </Button>
          }
        >
          <State q={recent} />
          {recent.data?.length === 0 && (
            <Empty>
              Start a game to see your move history and results here.
            </Empty>
          )}
          {recent.data?.map((g) => (
            <button className="row" key={g.id} onClick={() => resume(g.id)}>
              <ChessKnight />
              <span>
                {g.opening || "Starting position"}
                <small>
                  {new Date(g.updated_at).toLocaleString()} · {g.plies} plies
                </small>
              </span>
              <b>{g.result === "*" ? "Resume" : g.result}</b>
            </button>
          ))}
        </Panel>
        <Panel title="Runtime" extra={<Cpu size={18} />}>
          <Item label="Prediction">Maia 2 · {s.model}</Item>
          <Item label="Evaluation">{s.stockfish}</Item>
          <Item label="Rating profiles">{s.ratings}</Item>
          <Item label="API CPU">{s.cpu.toFixed(1)}%</Item>
          <Item label="Resident memory">
            {(s.rss / 1048576).toFixed(0)} MiB
          </Item>
        </Panel>
      </div>
    </>
  );
}
function Health({ s }: { s: Status }) {
  return (
    <div className="columns">
      <Panel title="Services">
        {Object.entries({
          "Stockfish pool": s.healthy > 0,
          PostgreSQL: s.postgres,
          Redis: s.redis,
          ClickHouse: s.clickhouse,
        }).map(([name, ok]) => (
          <Item key={name} label={name}>
            <Badge ok={ok}>{ok ? "Ready" : "Unavailable"}</Badge>
          </Item>
        ))}
        <Item label="Model">Maia 2 · {s.model}</Item>
        <Item label="Startup">{s.cold_ms} ms</Item>
      </Panel>
      <Panel title="Since startup">
        {Object.entries({
          "HTTP requests": s.requests,
          "Server errors": s.errors,
          "Engine failures": s.engine_failures,
          Decisions: s.decisions,
          Timeouts: s.timeouts,
          Fallbacks: s.fallbacks,
          "Redis policy hits": s.redis_hits,
        }).map(([k, v]) => (
          <Item key={k} label={k}>
            {v}
          </Item>
        ))}
      </Panel>
    </div>
  );
}
function Workspace({ session }: { session: Session }) {
  const [page, setPage] = useState(0),
    [drawer, setDrawer] = useState(false),
    [game, setGame] = useState<string | null>(null),
    [pgn, setPgn] = useState("");
  const [light, setLight] = useState(localStorage.getItem("theme") === "light");
  const status = useRead<Status>("status", 6000);
  const s = status.data;
  function go(n: number) {
    setDrawer(false);
    setPage(n);
    window.scrollTo(0, 0);
  }
  function theme() {
    localStorage.setItem("theme", light ? "dark" : "light");
    setLight(!light);
  }
  const logout = () => {
    void api("sessions", "DELETE").finally(clearSession);
  };
  const signOut = (
    <Button variant="outline" onClick={logout}>
      <LogOut /> Sign out
    </Button>
  );
  const content = [
    s && (
      <Overview
        s={s}
        go={go}
        resume={(id) => {
          setGame(id);
          go(1);
        }}
      />
    ),
    <Training
      id={game}
      setId={setGame}
      review={(v) => {
        setPgn(v);
        go(2);
      }}
    />,
    <Analysis initial={pgn} />,
    <Openings />,
    <Config />,
    <Profiles kind="behavior" />,
    <Profiles kind="rating" />,
    <Models />,
    <Datasets go={() => go(9)} />,
    <Jobs />,
    <Calibration />,
    <Benchmarks />,
    s && <Health s={s} />,
    <Panel title="Workspace preferences">
      <Item label="Color scheme">
        <Button variant="outline" onClick={theme}>
          Use {light ? "dark" : "light"} mode
        </Button>
      </Item>
      <Item label="Access">{session.role}</Item>
      <Item label="Session">{signOut}</Item>
    </Panel>,
  ][page];
  return (
    <div className={"app" + (light ? " light" : "")}>
      {drawer && (
        <button
          aria-label="Close menu"
          className="shade"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className={drawer ? "show" : ""}>
        <div className="aside-head">
          <Logo />
          <button
            className="mobile"
            onClick={() => setDrawer(false)}
            aria-label="Close navigation"
          >
            <X />
          </button>
        </div>
        <nav>
          {pages.map(([name, Icon], i) => (
            <div key={name}>
              {groups[i] && <h3>{groups[i]}</h3>}
              <button
                aria-current={page === i ? "page" : undefined}
                onClick={() => go(i)}
              >
                <Icon />
                {name}
              </button>
            </div>
          ))}
        </nav>
        <div className="account">
          <Layers3 />
          <span>
            Local workspace<small>{session.role}</small>
          </span>
          <button aria-label="Sign out" onClick={logout}>
            <LogOut />
          </button>
        </div>
      </aside>
      <main>
        <header>
          <button
            className="mobile"
            aria-label="Open menu"
            onClick={() => setDrawer(true)}
          >
            <Menu />
          </button>
          <PanelLeftClose className="desktop" />
          <span>Workspace</span>
          <em>/</em>
          <b>{pages[page][0]}</b>
          <Badge ok={!!s?.healthy && !status.isError}>
            {status.isError
              ? "Offline"
              : !s
                ? "Connecting"
                : s.healthy
                  ? "Engine ready"
                  : "Recovering"}
          </Badge>
        </header>
        <article key={page}>
          <div className="page-title">
            <h1>{pages[page][0]}</h1>
            {page !== 0 && page !== 1 && (
              <Button variant="outline" onClick={() => go(1)}>
                <Swords />
                Train
              </Button>
            )}
          </div>
          <State q={status} />
          {content}
        </article>
      </main>
    </div>
  );
}
function App() {
  const [session, set] = useState(readSession);
  useEffect(() => {
    const clear = () => set(null);
    window.addEventListener("signed-out", clear);
    return () => window.removeEventListener("signed-out", clear);
  }, []);
  return session ? <Workspace session={session} /> : <SignIn done={set} />;
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
