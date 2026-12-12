import { decimal } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBytes, formatPercent, formatShortDate } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";
import type { DashboardData } from "@/types";
import { Database, HardDrive } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { EmptyState } from "@/components/EmptyState";
export function StoragePage({ dashboard }: { dashboard: DashboardData }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { run } = dashboard;
  const torrentData = Number(dashboard.reclaimable_bytes || 0) + Number(dashboard.protected_bytes || 0);

  return (
    <div className="space-y-6 pt-5">
      <section className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <MetricCard
            icon={<HardDrive className="h-4 w-4" />}
            label={t("Disk used")}
            value={formatPercent(run.disk_used_percent)}
            detail={`${formatBytes(run.disk_used_bytes)} ${language === "fr" ? "sur" : "of"} ${formatBytes(run.disk_total_bytes)}`}
          />
          <MetricCard
            icon={<Database className="h-4 w-4" />}
            label={t("Managed torrent data")}
            value={formatBytes(torrentData)}
            detail={t("Unique data represented by retained completed torrent clusters")}
          />
        </div>
      </section>

      <section>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>{t("Disk usage history")}</CardTitle>
          </CardHeader>
          <CardContent>
            <DiskHistoryChart history={dashboard.history} />
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <LegendDot color="var(--chart-radarr)" label="Radarr" />
              <LegendDot color="var(--chart-sonarr)" label="Sonarr" />
              <LegendDot color="var(--chart-autobrr)" label="Autobrr" />
              <LegendDot color="var(--chart-other)" label={t("Other / unclassified")} />
              <LegendLine color="var(--destructive)" label={t("High watermark")} dashed />
              <LegendLine color="var(--chart-low)" label={t("Low watermark")} dashed />
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between gap-2 text-muted-foreground">
          <span className="text-sm font-medium uppercase tracking-wide">{label}</span>
          {icon}
        </div>
        <div className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
        <p className="mt-1 min-h-8 text-xs leading-relaxed text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

function DiskHistoryChart({ history }: { history: DashboardData["history"] }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const data = useMemo(
    () =>
      history.map((entry) => {
        const categories = entry.category_usage || {};
        const categoryBytes = (name: string) =>
          Object.entries(categories)
            .filter(([category]) => category.toLowerCase() === name)
            .reduce((sum, [, bytes]) => sum + Number(bytes || 0), 0);
        const radarr = categoryBytes("radarr");
        const sonarr = categoryBytes("sonarr");
        const autobrr = categoryBytes("autobrr");
        const used = Number(entry.disk_used_bytes || 0);
        const diskTotal = Number(entry.disk_total_bytes || 0);
        const attributed = radarr + sonarr + autobrr;
        const scale = attributed > used && attributed > 0 ? used / attributed : 1;
        const values = {
          Radarr: radarr * scale,
          Sonarr: sonarr * scale,
          Autobrr: autobrr * scale,
        };
        const other = Math.max(0, used - values.Radarr - values.Sonarr - values.Autobrr);
        const ratio = diskTotal > 0 ? 100 / diskTotal : 0;
        return {
          timestamp: entry.timestamp,
          date: formatShortDate(entry.timestamp, language),
          Radarr: values.Radarr * ratio,
          Sonarr: values.Sonarr * ratio,
          Autobrr: values.Autobrr * ratio,
          Other: other * ratio,
          Total: diskTotal > 0 ? (used / diskTotal) * 100 : 0,
          High: entry.high_watermark_percent || 85,
          Low: entry.low_watermark_percent || 80,
        };
      }),
    [history, language],
  );

  if (data.length === 0) return <EmptyState message={t("No history yet.")} />;

  return (
    <div className="h-[310px] w-full pt-2">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, left: 2, bottom: 2 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            minTickGap={35}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 20, 40, 60, 80, 100]}
            tickFormatter={(value: number) => (value === 0 ? "" : `${value}%`)}
            tickLine={false}
            axisLine={false}
            width={43}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
          />
          <Tooltip content={<DiskTooltip />} />
          <Area
            type="monotone"
            dataKey="Radarr"
            stackId="disk"
            stroke="var(--chart-radarr)"
            fill="var(--chart-radarr)"
            fillOpacity={0.82}
            strokeWidth={1}
          />
          <Area
            type="monotone"
            dataKey="Sonarr"
            stackId="disk"
            stroke="var(--chart-sonarr)"
            fill="var(--chart-sonarr)"
            fillOpacity={0.82}
            strokeWidth={1}
          />
          <Area
            type="monotone"
            dataKey="Autobrr"
            stackId="disk"
            stroke="var(--chart-autobrr)"
            fill="var(--chart-autobrr)"
            fillOpacity={0.82}
            strokeWidth={1}
          />
          <Area
            type="monotone"
            dataKey="Other"
            stackId="disk"
            stroke="var(--chart-other)"
            fill="var(--chart-other)"
            fillOpacity={0.82}
            strokeWidth={1}
          />
          <Line
            type="monotone"
            dataKey="Total"
            stroke="var(--foreground)"
            strokeWidth={1.7}
            dot={false}
            activeDot={{ r: 3 }}
          />
          <ReferenceLine y={data[data.length - 1]?.High} stroke="var(--destructive)" strokeDasharray="5 4" />
          <ReferenceLine y={data[data.length - 1]?.Low} stroke="var(--chart-low)" strokeDasharray="5 4" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function DiskTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color?: string }>;
  label?: string;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">{label}</p>
      {payload
        .filter((item) => item.name !== "High" && item.name !== "Low")
        .map((item) => (
          <div key={item.name} className="flex items-center justify-between gap-6 py-0.5">
            <span className="text-muted-foreground">{t(item.name)}</span>
            <span className="font-mono tabular-nums">{decimal(Number(item.value), 2)}%</span>
          </div>
        ))}
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-2 w-2 rounded-sm" style={{ background: color }} />
      {label}
    </span>
  );
}

function LegendLine({ color, label, dashed = false }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`w-4 border-t-2 ${dashed ? "border-dashed" : ""}`} style={{ borderColor: color }} />
      {label}
    </span>
  );
}
