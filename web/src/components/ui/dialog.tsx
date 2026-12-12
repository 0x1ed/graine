import * as Dialog from "@radix-ui/react-dialog";
import * as Alert from "@radix-ui/react-alert-dialog";
import type { ReactNode } from "react";
const overlay = "fixed inset-0 z-50 bg-black/55";
const content =
  "fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl";
export function Modal({
  alert = false,
  open,
  onClose,
  title,
  description,
  children,
}: {
  alert?: boolean;
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  children: ReactNode;
}) {
  const Primitive = alert ? Alert : Dialog;
  return (
    <Primitive.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <Primitive.Portal>
        <Primitive.Overlay className={overlay} />
        <Primitive.Content className={content}>
          <Primitive.Title className="text-lg font-semibold">{title}</Primitive.Title>
          <Primitive.Description className="mb-4 mt-1 text-sm text-muted-foreground">
            {description}
          </Primitive.Description>
          {children}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
export const AlertCancel = Alert.Cancel;
