import MuiToggleButton from "@mui/material/ToggleButton";
import MuiToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import type { ReactNode } from "react";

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
    <MuiToggleButtonGroup
      exclusive
      size="small"
      className={className}
      aria-label={label}
      value={value}
      onChange={(_event, next) => {
        if (next) onChange(next as T);
      }}
    >
      {options.map(([option, text]) => (
        <MuiToggleButton key={option} value={option}>
          {text}
        </MuiToggleButton>
      ))}
    </MuiToggleButtonGroup>
  );
}
