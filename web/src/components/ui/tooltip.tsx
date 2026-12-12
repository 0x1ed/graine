import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
export const TooltipProvider = Tooltip.Provider;
export function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          collisionPadding={12}
          style={{
            maxHeight: "min(60dvh, var(--radix-tooltip-content-available-height))",
            maxWidth: "min(20rem, var(--radix-tooltip-content-available-width))",
          }}
          className="z-50 overflow-y-auto overscroll-contain whitespace-pre-line break-words rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
