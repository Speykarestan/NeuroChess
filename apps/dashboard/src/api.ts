import { QueryClient, useQuery, useMutation } from "@tanstack/react-query";
import type { components } from "./schema";
type Types = components["schemas"];
export type Profile = Types["Profile"];
export type Setup = Types["Setup"];
export type Settings = Types["Settings"];
export type Snapshot = Types["Snapshot"];
export type Match = Types["Match"];
export type Session = Types["Session"];
export type Review = Types["Review"];
export type Dataset = Types["Dataset"];
export type Opening = Types["Opening"];
export type Status = {
  model: string;
  stockfish: string;
  workers: number;
  active: number;
  healthy: number;
  ratings: number;
  queue: number;
  engine_failures: number;
  games: number;
  moves: number;
  jobs: number;
  cache_hits: number;
  cache_misses: number;
  redis_hits: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  timeouts: number;
  fallbacks: number;
  rss: number;
  cpu: number;
  redis: boolean;
  clickhouse: boolean;
  postgres: boolean;
  requests: number;
  errors: number;
  cold_ms: number;
  decisions: number;
};
export type Model = {
  active: string;
  version: string;
  available: string[];
  sha256: string;
  max_error: number;
  runtime: string;
};
export type Group = {
  band: number;
  phase: string;
  speed: string;
  label: string;
  n: number;
  acpl: number;
  accuracy: number;
};
export type Job = {
  id: string;
  month: string;
  state: string;
  config: Dataset;
  games: number;
  moves: number;
  checkpoint: number;
  bytes: number;
  total: number | null;
  summary?: { groups: Group[]; results: { result: string; n: number }[] };
  error?: string;
};
export type Recent = {
  id: string;
  updated_at: string;
  opening: string | null;
  result: string;
  plies: number;
};
export type Analysis = {
  id: string;
  date: string;
  opening?: Opening;
  rows: Review[];
  pgn: string;
  accuracy: number;
  acpl: number;
  counts: Record<string, number>;
  version: string;
};
export type Run = {
  id: string;
  date: string;
  samples: number[];
  p50: number;
  p95: number;
  p99: number;
  timeouts: number;
  fallbacks: number;
  model_sha: string;
};
export type Calibration = {
  id: string;
  date: string;
  estimate: number;
  interval: number[];
  wins: number;
  draws: number;
  losses: number;
  human: Record<string, number>;
  simulated: Record<string, number>;
  observed: number;
  expected: number;
  config: { rating: number; opponent: number };
  games: string[];
};
export const client = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 2000, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});
export const profile: Profile = {
  min_rating: 400,
  max_rating: 3000,
  style: "Balanced",
  target_acpl: 35,
  preferred_eco: "",
  dataset: null,
};
export const defaultSetup: Setup = {
  rating: 1500,
  opponent: 1500,
  seconds: 300,
  increment: 3,
  seed: 42,
  profile,
};
export function readSession(): Session | null {
  try {
    return JSON.parse(sessionStorage.getItem("nc-session") || "null");
  } catch {
    return null;
  }
}
export function clearSession() {
  sessionStorage.removeItem("nc-session");
  client.clear();
  window.dispatchEvent(new Event("signed-out"));
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/v1/" + path, {
    method,
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (key ?? readSession()?.token ?? ""),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !key) clearSession();
    const errors: Record<string, string> = {
      unauthorized: "The access key is invalid or expired.",
      forbidden: "Your role cannot perform this action.",
      invalid_input: "Check the values, game result and legal moves.",
      unavailable: "Service unavailable. Check engine and storage health.",
      version_conflict: "This record changed. Reload before saving.",
      busy: "Capacity reached. Please try again shortly.",
      missing_holdout_band:
        "The held-out sample has no blitz moves in this rating band.",
      single_thread_required: "Set one engine thread for reproducible games.",
    };
    throw new Error(
      errors[data.error] ||
        data.error?.replaceAll("_", " ") ||
        "Request failed (" + res.status + ")",
    );
  }
  return data as T;
}
export function useRead<T>(path: string, interval?: number, enabled = true) {
  return useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => api<T>(path, "GET", undefined, undefined, signal),
    refetchInterval: interval,
    enabled,
  });
}
export function useAction<T, R>(
  send: (v: T) => Promise<R>,
  onDone?: (r: R) => void,
) {
  return useMutation({
    mutationFn: send,
    onSuccess(r) {
      onDone?.(r);
      void client.invalidateQueries();
    },
  });
}
export const clock = (ms: number) => {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};
export function distribution(groups: Group[]) {
  const counts: Record<string, number> = {};
  let sum = 0,
    n = 0,
    accuracy = 0;
  groups.forEach((g) => {
    counts[g.label] = (counts[g.label] || 0) + g.n;
    sum += g.acpl * g.n;
    accuracy += g.accuracy * g.n;
    n += g.n;
  });
  return {
    counts,
    n,
    acpl: n ? sum / n : null,
    accuracy: n ? accuracy / n : null,
  };
}
export function percentage(count: number, total: number) {
  return total ? ((100 * count) / total).toFixed(1) + "%" : "—";
}
export function downloadPGN(pgn: string) {
  const url = URL.createObjectURL(
    new Blob([pgn], { type: "application/x-chess-pgn" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "NeuroChess.pgn";
  a.click();
  URL.revokeObjectURL(url);
}
