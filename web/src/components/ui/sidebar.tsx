import CloseIcon from "@mui/icons-material/Close";
import MenuIcon from "@mui/icons-material/Menu";
import IconButton from "@mui/material/IconButton";
import Drawer from "@mui/material/Drawer";
import { useState, type ReactNode } from "react";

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
      <Drawer
        variant="permanent"
        open
        sx={{
          display: { xs: "none", md: "block" },
          width: 0,
          "& .MuiDrawer-paper": { width: 202, position: "fixed" },
        }}
        slotProps={{ paper: { className: "sidebar" } }}
      >
        {children(() => {})}
      </Drawer>
      <IconButton
        aria-label={label}
        onClick={() => setOpen(true)}
        sx={{ display: { xs: "inline-flex", md: "none" } }}
      >
        <MenuIcon />
      </IconButton>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        slotProps={{ paper: { className: "sidebar", sx: { width: 256 } } }}
      >
        <div className="flex justify-end">
          <IconButton aria-label={closeLabel} onClick={() => setOpen(false)}>
            <CloseIcon />
          </IconButton>
        </div>
        <div className="sr-only">{label}</div>
        {children(() => setOpen(false))}
      </Drawer>
    </>
  );
}
