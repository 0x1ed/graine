import { Filter } from "@/components/Filter";
import { translate, useLanguage } from "@/lib/i18n";
import type { PeriodKey, TrackerMetric } from "@/types";

const PERIOD_LABELS: Record<PeriodKey, string> = {
  all: "All time",
  year: "This year",
  month: "This month",
  week: "This week",
};
export const TRACKER_METRICS: { value: TrackerMetric; label: string }[] = [
  { value: "total_net_bytes", label: "Total net" },
  { value: "cross_seed_net_bytes", label: "Cross-seed net" },
  { value: "regular_net_bytes", label: "Regular net" },
];

export function PeriodFilter({ value, onChange }: { value: PeriodKey; onChange: (k: PeriodKey) => void }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  return (
    <Filter
      label={t("Period")}
      value={value}
      onChange={onChange}
      options={Object.entries(PERIOD_LABELS).map(([v, k]) => [v as PeriodKey, t(k)])}
    />
  );
}

export const EMPTY_PERIOD = { torrents: [], tracker_history: [] };
