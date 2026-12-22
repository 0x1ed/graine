import { ByteTick } from "@/components/ByteTick";
import { Filter } from "@/components/Filter";
import { Card, CardContent } from "@/components/ui/card";
import { formatNetBytes, formatShortDate } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";
import { byteAxis, trackerColor } from "@/lib/tracker";
import type { DashboardData, PeriodKey, TrackerMetric } from "@/types";
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { EmptyState } from "@/components/EmptyState";
import { EMPTY_PERIOD, PeriodFilter, TRACKER_METRICS } from "@/components/period";
import { TrackerContext, TrackerLabel } from "@/components/trackers";
import { RankingPage } from "@/pages/Ranking";
export function Overview({
  dashboard,
  trackerPeriod,
  setTrackerPeriod,
  trackerMetric,
  setTrackerMetric,
  rankingSearch,
  setRankingSearch,
}: {
  dashboard: DashboardData;
  trackerPeriod: PeriodKey;
  setTrackerPeriod: (value: PeriodKey) => void;
  trackerMetric: TrackerMetric;
  setTrackerMetric: (value: TrackerMetric) => void;
  rankingSearch: string;
  setRankingSearch: (value: string) => void;
}) {
  return (
    <div className="space-y-6 pt-5">
      <TrackerPerformance
        periods={dashboard.periods}
        trackerPeriod={trackerPeriod}
        setTrackerPeriod={setTrackerPeriod}
        trackerMetric={trackerMetric}
        setTrackerMetric={setTrackerMetric}
      />
      <RankingPage rows={dashboard.ranking} search={rankingSearch} onSearch={setRankingSearch} />
    </div>
  );
}

function TrackerPerformance({
  periods,
  trackerPeriod,
  setTrackerPeriod,
  trackerMetric,
  setTrackerMetric,
}: {
  periods: DashboardData["periods"];
  trackerPeriod: PeriodKey;
  setTrackerPeriod: (value: PeriodKey) => void;
  trackerMetric: TrackerMetric;
  setTrackerMetric: (value: TrackerMetric) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { hidePublic } = useContext(TrackerContext);
  const [trackerLegendHasOverflow, setTrackerLegendHasOverflow] = useState(false);
  const [trackerLegendAtTop, setTrackerLegendAtTop] = useState(true);
  const [trackerLegendAtBottom, setTrackerLegendAtBottom] = useState(false);
  const trackerLegendRef = useRef<HTMLDivElement>(null);
  const trackerChartRef = useRef<HTMLDivElement>(null);
  const [trackerLegendIndent, setTrackerLegendIndent] = useState(0);
  const [activeTracker, setActiveTracker] = useState<string | null>(null);
  const [hiddenTrackers, setHiddenTrackers] = useState<Set<string>>(() => new Set());
  const periodData = periods[trackerPeriod] || EMPTY_PERIOD;
  const trackerNames = useMemo(
    () =>
      [...new Set(periodData.tracker_history.flatMap((point) => Object.keys(point.trackers || {})))].sort(),
    [periodData.tracker_history],
  );

  const trackerData = useMemo(
    () =>
      periodData.tracker_history.map((point) => {
        const row: Record<string, number | string> = {
          timestamp: point.timestamp,
          date: formatShortDate(point.timestamp, language),
        };
        for (const name of trackerNames) {
          row[name] = Number(point.trackers?.[name]?.[trackerMetric] || 0);
        }
        return row;
      }),
    [periodData.tracker_history, trackerNames, trackerMetric, language],
  );

  const xAxisTicks = useMemo(
    () => trackerData.slice(1, -1).map((point) => point.date),
    [trackerData],
  );

  const lastPoint = trackerData[trackerData.length - 1];
  const availableSeries = trackerNames
    .filter(
      (name) =>
        !(hidePublic && name.toLowerCase() === "public") &&
        (name.toLowerCase() === "public" || trackerData.some((point) => Number(point[name]) !== 0)),
    )
    .sort((a, b) => Number(lastPoint?.[b] ?? 0) - Number(lastPoint?.[a] ?? 0));
  const shownSeries = availableSeries.filter((name) => !hiddenTrackers.has(name));
  const trackerPanelHeight = Math.min(300, Math.max(260, 84 + availableSeries.length * 42));
  const legendAboveChart = availableSeries.length <= 4;
  const hoveredTracker = activeTracker && shownSeries.includes(activeTracker) ? activeTracker : null;
  const visibleSeries = hoveredTracker ? [hoveredTracker] : shownSeries;
  const updateTrackerLegend = useCallback((element: HTMLDivElement) => {
    const maxScroll = element.scrollHeight - element.clientHeight;
    const hasOverflow = maxScroll > 1;
    setTrackerLegendHasOverflow(hasOverflow);
    setTrackerLegendAtTop(element.scrollTop <= 1);
    setTrackerLegendAtBottom(
      !hasOverflow || Math.ceil(element.scrollTop + element.clientHeight) >= element.scrollHeight - 1,
    );
  }, []);

  useLayoutEffect(() => {
    const element = trackerLegendRef.current;
    if (!element) return;

    updateTrackerLegend(element);
    const observer = new ResizeObserver(() => updateTrackerLegend(element));
    observer.observe(element);

    return () => observer.disconnect();
  }, [trackerPeriod, trackerMetric, availableSeries.length, updateTrackerLegend]);

  useLayoutEffect(() => {
    const chart = trackerChartRef.current;
    if (!chart || !legendAboveChart) {
      setTrackerLegendIndent(0);
      return;
    }
    let frame = 0;
    const updateIndent = () => {
      const chartLeft = chart.getBoundingClientRect().left;
      let labelTop = Number.POSITIVE_INFINITY;
      let labelLeft = chartLeft;
      chart.querySelectorAll(".recharts-yAxis text").forEach((tick) => {
        const rect = tick.getBoundingClientRect();
        if (rect.top < labelTop) {
          labelTop = rect.top;
          labelLeft = rect.left;
        }
      });
      setTrackerLegendIndent(Math.max(0, Math.round(labelLeft - chartLeft)));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateIndent);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(chart);
    const mutations = new MutationObserver(schedule);
    mutations.observe(chart, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
    };
  }, [legendAboveChart, trackerPeriod, trackerMetric, trackerData, availableSeries.length]);

  const axis = byteAxis(trackerData.flatMap((point) => availableSeries.map((name) => Number(point[name]))));

  return (
    <section className="space-y-3">
      <h2>{t("Tracker performance")}</h2>
      <div className="filter-bar">
        <div className="flex flex-wrap items-center gap-3">
          <PeriodFilter value={trackerPeriod} onChange={setTrackerPeriod} />
          <Filter
            label={t("Metric")}
            value={trackerMetric}
            onChange={setTrackerMetric}
            options={TRACKER_METRICS.map((m) => [m.value, t(m.label)])}
          />
        </div>
      </div>
      <Card>
        <CardContent
          className={`performance pt-5 ${legendAboveChart ? "tracker-legend-top" : ""}`}
          style={{ "--tracker-panel-height": `${trackerPanelHeight}px` } as CSSProperties}
        >
          {trackerData.length === 0 || availableSeries.length === 0 ? (
            <EmptyState message={t("No tracker activity recorded for this period yet.")} />
          ) : (
            <>
              <div className="tracker-chart w-full" ref={trackerChartRef}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trackerData} margin={{ top: 22, right: 18, left: 0, bottom: 10 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tickLine={false}
                      axisLine={false}
                      ticks={xAxisTicks}
                      interval="equidistantPreserveStart"
                      minTickGap={35}
                      tickMargin={12}
                      height={34}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                    />
                    <YAxis
                      ticks={axis.ticks}
                      domain={axis.domain}
                      tickFormatter={axis.format}
                      tickLine={false}
                      axisLine={false}
                      width={axis.width}
                      tickMargin={6}
                      tick={<ByteTick format={axis.format} />}
                    />
                    <ReferenceLine y={0} stroke="var(--border)" />
                    <Tooltip content={<TrackerTooltip metric={trackerMetric} />} wrapperStyle={{ zIndex: 20 }} />
                    {visibleSeries.map((name) => (
                      <Line
                        key={name}
                        type="monotone"
                        name={name}
                        dataKey={(row: Record<string, number | string>) => Number(row[name])}
                        stroke={trackerColor(name)}
                        strokeWidth={2}
                        dot={false}
                        activeDot={{ r: 4 }}
                        animationDuration={500}
                        animationEasing="linear"
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="tracker-sidebar">
                <div
                  className="tracker-legend-wrap"
                  data-overflow={trackerLegendHasOverflow}
                  data-at-top={trackerLegendAtTop}
                  data-at-bottom={trackerLegendAtBottom}
                >
                  <div
                    ref={trackerLegendRef}
                    className="tracker-legend mt-3"
                    style={legendAboveChart ? { paddingLeft: trackerLegendIndent } : undefined}
                    onScroll={(event) => updateTrackerLegend(event.currentTarget)}
                  >
                    {availableSeries.map((name) => {
                      const last = trackerData[trackerData.length - 1];
                      return (
                        <button
                          key={name}
                          type="button"
                          aria-pressed={!hiddenTrackers.has(name)}
                          aria-label={`${name}: ${formatNetBytes(Number(last[name]))}`}
                          className="tracker-legend-row group flex cursor-pointer items-center gap-2 text-left text-xs outline-none"
                          onClick={() =>
                            setHiddenTrackers((current) => {
                              const next = new Set(current);
                              if (next.has(name)) next.delete(name);
                              else next.add(name);
                              return next;
                            })
                          }
                          onPointerMove={() => setActiveTracker(name)}
                          onPointerLeave={() => setActiveTracker(null)}
                          onFocus={() => setActiveTracker(name)}
                          onBlur={() => setActiveTracker(null)}
                        >
                          <TrackerLabel
                            name={name}
                            focusable={false}
                            showTooltip={false}
                            className={`transition-colors group-hover:text-foreground group-focus-visible:underline ${hiddenTrackers.has(name) ? "opacity-40" : ""}`}
                          />
                          <span
                            className={`font-mono tabular-nums ${Number(last[name]) >= 0 ? "text-primary" : "text-destructive"} ${hiddenTrackers.has(name) ? "opacity-40" : ""}`}
                          >
                            {formatNetBytes(Number(last[name]))}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="tracker-legend-cue tracker-legend-cue-top" aria-hidden="true">
                    ⌃
                  </div>
                  <div className="tracker-legend-cue tracker-legend-cue-bottom" aria-hidden="true">
                    ⌄
                  </div>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function TrackerTooltip({
  active,
  payload,
  label,
  metric,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color?: string }>;
  label?: string;
  metric: TrackerMetric;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  if (!active || !payload?.length) return null;
  const metricLabel = TRACKER_METRICS.find((item) => item.value === metric)?.label || "Net";
  return (
    <div className="max-w-[280px] rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">
        {label} · {t(metricLabel)}
      </p>
      {[...payload]
        .sort((a, b) => b.value - a.value)
        .map((item) => (
          <div key={item.name} className="flex items-center justify-between gap-5 py-0.5">
            <TrackerLabel name={item.name} />
            <span
              className={`font-mono tabular-nums ${Number(item.value) >= 0 ? "text-primary" : "text-destructive"}`}
            >
              {formatNetBytes(Number(item.value))}
            </span>
          </div>
        ))}
    </div>
  );
}
