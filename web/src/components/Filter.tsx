import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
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
      <Select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="filter-menu"
        size="small"
        inputProps={{ "aria-labelledby": id }}
      >
        {options.map(([key, text]) => (
          <MenuItem value={key} key={key}>
            {text}
          </MenuItem>
        ))}
      </Select>
    </div>
  );
}
