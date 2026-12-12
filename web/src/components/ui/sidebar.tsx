import { useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Menu, X } from "lucide-react";
import { Button } from "./button";

export function Sidebar({
  label,
  closeLabel,
  children,
}: {
  label: string;
  closeLabel: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <aside className="sidebar hidden min-[900px]:flex fixed inset-y-0 left-0 w-[202px] border-r">
        {children(() => {})}
      </aside>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <Button variant="ghost" size="icon" className="min-[900px]:hidden" aria-label={label}>
            <Menu />
          </Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55" />
          <Dialog.Content
            className="sidebar fixed inset-y-0 left-0 z-50 flex w-64"
            aria-describedby={undefined}
          >
            <Dialog.Title className="sr-only">{label}</Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" className="absolute top-4 right-3" aria-label={closeLabel}>
                <X />
              </Button>
            </Dialog.Close>
            {children(() => setOpen(false))}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
