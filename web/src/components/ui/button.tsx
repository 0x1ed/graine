import MuiButton, { type ButtonProps as MuiButtonProps } from "@mui/material/Button";
import { forwardRef } from "react";

export interface ButtonProps extends Omit<MuiButtonProps, "variant" | "size"> {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = "default", size = "default", sx, style, ...props }, ref) => {
    const materialVariant =
      variant === "default" || variant === "destructive" || variant === "secondary"
        ? "contained"
        : variant === "outline"
          ? "outlined"
          : "text";
    const color =
      variant === "destructive"
        ? "error"
        : variant === "default"
          ? "primary"
          : variant === "secondary"
            ? "secondary"
            : variant === "link"
              ? "primary"
              : "inherit";
    const materialSize = size === "sm" || size === "icon" ? "small" : size === "lg" ? "large" : "medium";

    return (
      <MuiButton
        ref={ref}
        variant={materialVariant}
        color={color}
        size={materialSize}
        data-variant={variant}
        sx={sx}
        style={
          size === "icon"
            ? { width: 36, height: 36, minWidth: 36, padding: 0, flexShrink: 0, ...style }
            : style
        }
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button };
