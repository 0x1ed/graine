import MuiSwitch, { type SwitchProps as MuiSwitchProps } from "@mui/material/Switch";

export type SwitchProps = Omit<MuiSwitchProps, "onChange"> & {
  onCheckedChange?: (checked: boolean) => void;
  onChange?: MuiSwitchProps["onChange"];
};

export function Switch({ onCheckedChange, onChange, size = "small", ...props }: SwitchProps) {
  return (
    <MuiSwitch
      size={size}
      {...props}
      onChange={(event, checked) => {
        onChange?.(event, checked);
        onCheckedChange?.(checked);
      }}
    />
  );
}
