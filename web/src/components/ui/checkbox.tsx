import MuiCheckbox, { type CheckboxProps as MuiCheckboxProps } from "@mui/material/Checkbox";

export type CheckboxProps = Omit<MuiCheckboxProps, "onChange"> & {
  onCheckedChange?: (checked: boolean) => void;
  onChange?: MuiCheckboxProps["onChange"];
};

export function Checkbox({ onCheckedChange, onChange, size = "small", ...props }: CheckboxProps) {
  return (
    <MuiCheckbox
      size={size}
      {...props}
      onChange={(event, checked) => {
        onChange?.(event, checked);
        onCheckedChange?.(checked);
      }}
    />
  );
}
