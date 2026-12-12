import { Command } from "cmdk";
import * as Popover from "@radix-ui/react-popover";
import { Button } from "./button";
import { useState } from "react";
export function CommandPicker({
  label,
  query,
  search,
  options,
  onSelect,
  disabled,
}: {
  label: string;
  query: string;
  search: (v: string) => void;
  options: { name: string; label: string }[];
  onSelect: (v: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        search("");
      }}
    >
      <Popover.Trigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled}>
          {label}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={5}
          className="z-50 w-64 rounded-lg border bg-popover p-1 shadow-lg"
        >
          <Command label={label} shouldFilter={false}>
            <Command.Input
              value={query}
              onValueChange={search}
              placeholder={label}
              className="h-9 w-full border-b bg-transparent px-2 text-sm outline-none"
            />
            <Command.List className="max-h-52 overflow-auto">
              {options.map((o) => (
                <Command.Item
                  key={o.name}
                  value={o.name}
                  onSelect={() => {
                    onSelect(o.name);
                    search("");
                    setOpen(false);
                  }}
                  className="cursor-pointer rounded px-2 py-1.5 text-sm data-[selected=true]:bg-accent"
                >
                  {o.label}
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
