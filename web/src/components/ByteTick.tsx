export function ByteTick({ x, y, payload, format }: { x?: number; y?: number; payload?: { value: number }; format: (value: number) => string }) {
  if (x == null || y == null || !payload) return null;
  return <text x={x} y={y} textAnchor="end" dominantBaseline="central" fontSize={11} fill="var(--muted-foreground)">{format(payload.value)}</text>;
}
