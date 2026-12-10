"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatMoney } from "@/lib/money";

// One colour pair everywhere on the spending screens, so personal and group shares are always distinguishable.
export const PERSONAL_COLOR = "#0d9488";
export const GROUP_COLOR = "#6366f1";

const short = (cents: number) => {
  const v = cents / 100;
  if (Math.abs(v) >= 1e7) return `${(v / 1e7).toFixed(1)}Cr`;
  if (Math.abs(v) >= 1e5) return `${(v / 1e5).toFixed(1)}L`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return v.toFixed(0);
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortMonth = (m: string) => MONTHS[Number(String(m).split("-")[1]) - 1] ?? String(m);
const trunc = (n: string) => (n.length > 13 ? `${n.slice(0, 12)}…` : n);
const legendStyle = { fontSize: 12 };

type CatRow = { name: string; icon: string; personal: number; group: number };

/** Personal vs your-share-of-group, per category (top categories, horizontal stacked bars). */
export function SpendByCategoryChart({ data, currency }: { data: CatRow[]; currency: string }) {
  const rows = data.slice(0, 8).map((d) => ({ ...d, label: `${d.icon} ${trunc(d.name)}` }));
  return (
    <div style={{ height: 48 + rows.length * 36 }} data-testid="chart-spend-category">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" horizontal={false} />
          <XAxis type="number" tickFormatter={short} tick={{ fontSize: 11 }} />
          <YAxis type="category" dataKey="label" width={118} tick={{ fontSize: 11 }} interval={0} />
          <Tooltip formatter={(v) => formatMoney(Number(v), currency)} />
          <Legend wrapperStyle={legendStyle} iconSize={10} />
          <Bar dataKey="personal" name="Personal" stackId="a" fill={PERSONAL_COLOR} isAnimationActive={false} />
          <Bar dataKey="group" name="Group share" stackId="a" fill={GROUP_COLOR} radius={[0, 4, 4, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Last 6 months, personal vs group share stacked. */
export function SpendTrendChart({ data, currency }: { data: { month: string; personal: number; group: number }[]; currency: string }) {
  return (
    <div className="h-52" data-testid="chart-spend-trend">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 4, left: -4 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="month" tick={{ fontSize: 11 }} tickFormatter={shortMonth} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={44} />
          <Tooltip formatter={(v) => formatMoney(Number(v), currency)} labelFormatter={(m) => String(m)} />
          <Legend wrapperStyle={legendStyle} iconSize={10} />
          <Bar dataKey="personal" name="Personal" stackId="a" fill={PERSONAL_COLOR} isAnimationActive={false} />
          <Bar dataKey="group" name="Group share" stackId="a" fill={GROUP_COLOR} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
