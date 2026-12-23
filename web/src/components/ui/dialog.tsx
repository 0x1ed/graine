import MuiDialog from "@mui/material/Dialog";
import MuiDialogContent from "@mui/material/DialogContent";
import MuiDialogContentText from "@mui/material/DialogContentText";
import MuiDialogTitle from "@mui/material/DialogTitle";
import type { ReactNode } from "react";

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
  const titleId = "graine-dialog-title";
  const descriptionId = "graine-dialog-description";
  return (
    <MuiDialog
      open={open}
      onClose={() => onClose()}
      role={alert ? "alertdialog" : "dialog"}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      fullWidth
      maxWidth="sm"
      scroll="paper"
    >
      <MuiDialogTitle id={titleId}>{title}</MuiDialogTitle>
      <MuiDialogContent>
        <MuiDialogContentText id={descriptionId} sx={{ mb: 2 }}>
          {description}
        </MuiDialogContentText>
        {children}
      </MuiDialogContent>
    </MuiDialog>
  );
}
