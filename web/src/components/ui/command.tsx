import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemText from "@mui/material/ListItemText";
import Popover from "@mui/material/Popover";
import TextField from "@mui/material/TextField";
import { useState } from "react";
import { Button } from "./button";

export function CommandPicker({
  label,
  query,
  search,
  options,
  onSelect,
  disabled,
}: {
  label: string;
  query: string;
  search: (v: string) => void;
  options: { name: string; label: string }[];
  onSelect: (v: string) => void;
  disabled: boolean;
}) {
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const close = () => {
    setAnchorEl(null);
    search("");
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={(event) => {
          search("");
          setAnchorEl(event.currentTarget);
        }}
      >
        {label}
      </Button>
      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={close}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      >
        <div className="w-64 p-1">
          <TextField
            autoFocus
            fullWidth
            size="small"
            value={query}
            onChange={(event) => search(event.target.value)}
            placeholder={label}
            label={label}
          />
          <List className="max-h-52 overflow-auto" aria-label={label}>
            {options.map((option) => (
              <ListItemButton
                key={option.name}
                onClick={() => {
                  onSelect(option.name);
                  search("");
                  setAnchorEl(null);
                }}
              >
                <ListItemText primary={option.label} />
              </ListItemButton>
            ))}
          </List>
        </div>
      </Popover>
    </>
  );
}
