import * as Group from "@radix-ui/react-toggle-group";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
export function ToggleGroup<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, ReactNode])[];
  className?: string;
}) {
  return (
    <Group.Root
      type="single"
      className={cn("modes", className)}
      aria-label={label}
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as T);
      }}
    >
      {options.map(([v, text]) => (
        <Group.Item
          className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          key={v}
          value={v}
        >
          {text}
        </Group.Item>
      ))}
    </Group.Root>
  );
}
