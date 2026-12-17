import type { ReactNode } from "react";
import {
  AlertCircle,
  LoaderCircle,
  CheckCircle2,
  ChessKnight,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { percentage } from "./api";
export { Button } from "./components/ui/button";
export function Logo() {
  return (
    <div className="logo">
      <span>
        <ChessKnight size={23} strokeWidth={2.2} />
      </span>
      NeuroChess
    </div>
  );
}
export function Panel({
  title,
  extra,
  children,
  className = "",
}: {
  title?: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={"panel " + className}>
      {title && (
        <div className="panel-title">
          <h2>{title}</h2>
          {extra}
        </div>
      )}
      {children}
    </section>
  );
}
export function State({
  q,
  success,
}: {
  q: { isPending?: boolean; error?: Error | null; isSuccess?: boolean };
  success?: string;
}) {
  if (q.error)
    return (
      <div role="alert" className="notice error">
        <AlertCircle />
        {q.error.message}
      </div>
    );
  if (q.isPending)
    return (
      <div className="notice" role="status">
        <LoaderCircle className="animate-spin" />
        Working…
      </div>
    );
  if (q.isSuccess && success)
    return (
      <div className="notice" role="status">
        <CheckCircle2 />
        {success}
      </div>
    );
  return null;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
export function Field({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  return (
    <label>
      <span>{name}</span>
      {children}
    </label>
  );
}
export function Stat({
  name,
  value,
  detail,
}: {
  name: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="stat">
      <span>{name}</span>
      <strong>{value ?? "—"}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}
export function Badge({
  ok = true,
  children,
}: {
  ok?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={"badge " + (ok ? "" : "warn")}>
      <i />
      {children}
    </span>
  );
}
export function Item({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="item">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}
export function Breakdown({ counts }: { counts: Record<string, number> }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const data = Object.entries(counts)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);
  if (!total) return <Empty>No classified moves yet.</Empty>;
  return (
    <>
      <div
        className="chart"
        style={{ height: Math.max(145, data.length * 34) }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            layout="vertical"
            margin={{ right: 12, left: 0 }}
          >
            <XAxis type="number" hide />
            <YAxis
              type="category"
              dataKey="name"
              width={90}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--muted)", fontSize: 12 }}
            />
            <Tooltip
              cursor={false}
              contentStyle={{
                background: "var(--panel)",
                borderColor: "var(--line)",
                borderRadius: "8px",
              }}
            />
            <Bar dataKey="value" radius={[0, 4, 4, 0]} barSize={12}>
              {data.map((d) => (
                <Cell
                  key={d.name}
                  fill={
                    ["Blunder", "Mistake"].includes(d.name)
                      ? "#ec8976"
                      : d.name === "Inaccuracy"
                        ? "#d9b670"
                        : "#71ceae"
                  }
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {data.map(({ name, value }) => (
        <Item key={name} label={name}>
          {value} · {percentage(value, total)}
        </Item>
      ))}
    </>
  );
}
