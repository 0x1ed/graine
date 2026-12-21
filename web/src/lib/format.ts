import type { Language } from "./i18n";

const french = navigator.language.toLowerCase().startsWith("fr");
export function decimal(value: number, digits: number) {
  const number = value.toFixed(digits);
  return french ? number.replace(".", ",") : number;
}

export function formatBytes(input: number | null | undefined): string {
  if (input === null || input === undefined || !Number.isFinite(input)) return "—";
  const value = Number(input);
  const absolute = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  if (absolute >= 1024 ** 4) return `${sign}${decimal(absolute / 1024 ** 4, 2)} TiB`;
  if (absolute >= 1024 ** 3) return `${sign}${decimal(absolute / 1024 ** 3, 2)} GiB`;
  if (absolute >= 1024 ** 2) return `${sign}${decimal(absolute / 1024 ** 2, 1)} MiB`;
  if (absolute >= 1024) return `${sign}${decimal(absolute / 1024, 1)} KiB`;
  return `${sign}${absolute.toFixed(0)} B`;
}

export function formatNetBytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${formatBytes(Math.abs(value))}`;
}

function dateLocale(language: Language): string {
  return language === "fr" ? "fr-FR" : "en-US";
}

export function formatShortDate(timestamp: number | null | undefined, language: Language = "en"): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp * 1000);
  const year = date.getFullYear();
  return new Intl.DateTimeFormat(dateLocale(language), {
    day: "numeric",
    month: "short",
    ...(year !== new Date().getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
}

export function formatDate(timestamp: number | null | undefined, language: Language = "en"): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp * 1000);
  const time = new Intl.DateTimeFormat(dateLocale(language), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${formatShortDate(timestamp, language)} · ${time}`;
}

export function formatActivityDate(timestamp: number | null | undefined, language: Language = "en"): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—";

  const elapsed = Math.floor(Date.now() / 1000) - timestamp;
  const age = Math.abs(elapsed);
  if (age < 60) return language === "fr" ? "à l’instant" : "now";

  let unit: string;
  let amount: number;
  if (age < 60 * 60) {
    unit = language === "fr" ? "min" : "m";
    amount = Math.floor(age / 60);
  } else if (age < 24 * 60 * 60) {
    unit = "h";
    amount = Math.floor(age / (60 * 60));
  } else if (age < 7 * 24 * 60 * 60) {
    unit = language === "fr" ? "j" : "d";
    amount = Math.floor(age / (24 * 60 * 60));
  } else {
    return formatShortDate(timestamp, language);
  }

  if (language === "fr") return elapsed > 0 ? `il y a ${amount} ${unit}` : `dans ${amount} ${unit}`;
  return elapsed > 0 ? `${amount}${unit} ago` : `in ${amount}${unit}`;
}

export function formatPercent(value: number | null | undefined): string {
  return `${decimal(Number(value || 0), 1)}${french ? " %" : "%"}`;
}

export function netUpload(uploaded: number, downloaded: number): number {
  return uploaded - downloaded;
}
