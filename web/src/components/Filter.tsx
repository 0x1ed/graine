import { Select, SelectTrigger, SelectValue, SelectItem, SelectContent } from "@/components/ui/select";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { useId } from "react";
export function Filter<T extends string>({
  label,
  value,
  onChange,
  options,
  menu = false,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
  menu?: boolean;
}) {
  const id = useId();
  return (
    <div className="filter-choice">
      <span id={id}>{label}</span>
      {!menu && (
        <ToggleGroup
          className="filter-options"
          label={label}
          value={value}
          onChange={onChange}
          options={options}
        />
      )}
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger aria-labelledby={id} className="filter-menu">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([key, text]) => (
            <SelectItem value={key} key={key}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
