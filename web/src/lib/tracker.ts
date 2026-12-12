function hashText(value: string) {
  let hash = 2166136261;
  for (const c of value) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return hash >>> 0;
}

export function trackerColor(name: string): string {
  const key = name.trim().toLowerCase();
  if (key === "public") return "#9ca3af";
  const parts = key.split(".");
  const suffixLength = parts.length > 2 && parts.at(-1)!.length === 2 && ["co", "com", "org", "net", "ac"].includes(parts.at(-2)!) ? 2 : 1;
  const stem = parts.length > 1 ? parts[Math.max(0, parts.length - suffixLength - 1)] : key;
  const hue = Math.floor(hashText(stem) / 2 ** 32 * 360);
  const lightness = 0.60 + (hashText(key) % 17) / 100;
  const chroma = 0.13 + (hashText(`chroma:${stem}`) % 5) / 100;
  return `oklch(${lightness.toFixed(2)} ${chroma.toFixed(2)} ${hue})`;
}

export function byteAxis(values: number[]) {
  const min = values.reduce((a, b) => Math.min(a, b), 0);
  const max = values.reduce((a, b) => Math.max(a, b), 0);
  const magnitude = Math.max(-min, max);
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const unitIndex = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.max(1, magnitude)) / Math.log(1024))));
  const unit = 1024 ** unitIndex;
  const raw = Math.max(1 / unit, (max - min) / unit / 5);
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find(n => n * base >= raw) ?? 10) * base;
  const low = Math.floor(min / unit / step), high = Math.max(low + 1, Math.ceil(max / unit / step));
  const ticks = Array.from({ length: high - low + 1 }, (_, i) => (low + i) * step * unit);
  const format = (value: number) => value === 0 ? "0" : `${Number((value / unit).toPrecision(6))}\u00a0${units[unitIndex]}`;
  const labels = ticks.map(format);
  const context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (context) context.font = `11px ${getComputedStyle(document.body).fontFamily}`;
  const width = Math.ceil(Math.max(...labels.map(label => context?.measureText(label).width ?? label.length * 7))) + 12;
  return { ticks, domain: [ticks[0], ticks[ticks.length - 1]] as [number, number], format, width };
}
