import OutlinedInput, { type OutlinedInputProps } from "@mui/material/OutlinedInput";
import { forwardRef } from "react";

type InputProps = Omit<OutlinedInputProps, "inputRef"> & {
  min?: number | string;
  max?: number | string;
  step?: number | string;
  maxLength?: number;
};

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ fullWidth = true, size = "small", min, max, step, maxLength, inputProps, ...props }, ref) => (
    <OutlinedInput
      inputRef={ref}
      fullWidth={fullWidth}
      size={size}
      inputProps={{ ...inputProps, min, max, step, maxLength }}
      {...props}
    />
  ),
);
Input.displayName = "Input";
