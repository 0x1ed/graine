import { Button } from "@/components/ui/button";
import { CommandPicker } from "@/components/ui/command";
import { Switch } from "@/components/ui/switch";
import { translate, useLanguage } from "@/lib/i18n";
import { X } from "lucide-react";
import { useState, type ReactNode } from "react";

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  hideLabel = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  const control = (
    <Switch checked={checked} disabled={disabled} aria-label={label} onCheckedChange={onChange} />
  );
  return hideLabel ? (
    control
  ) : (
    <label className="flex items-center justify-between gap-3 text-sm">
      {label}
      {control}
    </label>
  );
}

export const settingInput =
  "h-9 rounded-md border border-input bg-background/60 px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const numberInput = `h-8 w-[3rem] rounded-md border border-input bg-background/60 px-1 text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;

export function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-3.5">
      <div className="min-w-0 flex-1 basis-52">
        <div className="text-sm font-medium">{label}</div>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      <div className="min-w-0 max-w-full shrink-0">{children}</div>
    </div>
  );
}

export function CategoryPicker({
  values,
  available,
  onChange,
  disabled,
}: {
  values: string[];
  available: string[];
  onChange: (values: string[]) => void;
  disabled: boolean;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [query, setQuery] = useState("");

  const search = query.trim();
  const suggestions = available.filter(
    (name) =>
      !values.some((value) => value.toLowerCase() === name.toLowerCase()) &&
      name.toLowerCase().includes(search.toLowerCase()),
  );
  const custom =
    search &&
    !available.some((name) => name.toLowerCase() === search.toLowerCase()) &&
    !values.some((name) => name.toLowerCase() === search.toLowerCase()) &&
    !search.includes(",");
  const options = [
    ...suggestions.map((name) => ({ name, label: name })),
    ...(custom ? [{ name: search, label: `${t("Add")} “${search}”` }] : []),
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {values.map((name) => (
        <Button
          type="button"
          key={name}
          size="sm"
          variant="secondary"
          disabled={disabled}
          aria-label={t("Remove") + " " + name}
          onClick={() => onChange(values.filter((v) => v !== name))}
        >
          {name}
          <X />
        </Button>
      ))}
      <CommandPicker
        disabled={disabled}
        query={query}
        search={setQuery}
        label={t("Add category…")}
        options={options}
        onSelect={(name) => onChange([...values, name])}
      />
    </div>
  );
}
