export default function AxisTick({ x = 0, y = 0, payload, format }: {
  x?: number; y?: number; payload?: { value: number }; format: (value: number) => string;
}) {
  return <text x={x} y={y} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--muted-foreground)">{format(payload?.value ?? 0)}</text>;
}
