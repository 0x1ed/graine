import MuiTooltip from "@mui/material/Tooltip";
import type { ReactElement, ReactNode } from "react";

export function TooltipProvider({ children }: { children: ReactNode; delayDuration?: number }) {
  return <>{children}</>;
}

export function Hint({ label, children }: { label: string; children: ReactElement }) {
  return (
    <MuiTooltip
      title={label}
      enterDelay={250}
      arrow
      slotProps={{
        tooltip: {
          sx: { maxWidth: 320, whiteSpace: "pre-line", overflowWrap: "anywhere" },
        },
      }}
    >
      {children}
    </MuiTooltip>
  );
}
