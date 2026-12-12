import * as Primitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";
import type { ComponentProps } from "react";
export function Checkbox(props: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      {...props}
      className="grid size-4 shrink-0 place-items-center rounded border border-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
    >
      <Primitive.Indicator>
        <Check size={14} />
      </Primitive.Indicator>
    </Primitive.Root>
  );
}
