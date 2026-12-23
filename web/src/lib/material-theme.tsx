import CssBaseline from "@mui/material/CssBaseline";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { Palette } from "./settings";

type ColorScheme = { dark: boolean; palette: Palette };
type ColorSchemeSetter = (dark: boolean, palette: Palette) => void;

const ColorSchemeContext = createContext<ColorSchemeSetter>(() => {});

const colorTokens = {
  ink: {
    light: {
      primary: "#336947",
      primaryContrast: "#ffffff",
      background: "#fafafa",
      paper: "#ffffff",
      text: "#191919",
      muted: "#666666",
      divider: "#e2e2e2",
      error: "#a64f43",
      success: "#047857",
      warning: "#b45309",
    },
    dark: {
      primary: "#9acfa8",
      primaryContrast: "#090909",
      background: "#090909",
      paper: "#131313",
      text: "#e8ebe5",
      muted: "#a6a6a4",
      divider: "#2b2b2b",
      error: "#e18a7e",
      success: "#34d399",
      warning: "#fbbf24",
    },
  },
  plum: {
    light: {
      primary: "#51348c",
      primaryContrast: "#ffffff",
      background: "#ffffff",
      paper: "#ffffff",
      text: "#171522",
      muted: "#504b60",
      divider: "#d7d1e3",
      error: "#b84d63",
      success: "#38664a",
      warning: "#a2435a",
    },
    dark: {
      primary: "#b29bff",
      primaryContrast: "#101016",
      background: "#101016",
      paper: "#1a1a24",
      text: "#f5f3fa",
      muted: "#a3a0b3",
      divider: "#2b2b3a",
      error: "#ee8294",
      success: "#add5bc",
      warning: "#ee8294",
    },
  },
} as const;

export function useMaterialColorScheme() {
  return useContext(ColorSchemeContext);
}

export function MaterialThemeProvider({ children }: { children: ReactNode }) {
  const [scheme, setScheme] = useState<ColorScheme>(() => ({
    dark: typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
    palette:
      typeof document !== "undefined" && document.documentElement.dataset.palette === "plum"
        ? "plum"
        : "ink",
  }));
  const setColorScheme = useCallback<ColorSchemeSetter>((dark, palette) => {
    setScheme((previous) =>
      previous.dark === dark && previous.palette === palette ? previous : { dark, palette },
    );
  }, []);
  const theme = useMemo(() => {
    const tokens = colorTokens[scheme.palette][scheme.dark ? "dark" : "light"];
    return createTheme({
      palette: {
        mode: scheme.dark ? "dark" : "light",
        primary: { main: tokens.primary, contrastText: tokens.primaryContrast },
        secondary: { main: tokens.muted, contrastText: tokens.text },
        error: { main: tokens.error },
        success: { main: tokens.success },
        warning: { main: tokens.warning },
        info: { main: tokens.primary },
        background: { default: tokens.background, paper: tokens.paper },
        text: { primary: tokens.text, secondary: tokens.muted },
        divider: tokens.divider,
      },
      shape: { borderRadius: 12 },
      typography: {
        fontFamily: 'Roboto, "Helvetica Neue", Arial, sans-serif',
        button: { textTransform: "none" },
      },
      components: {
        MuiButton: {
          defaultProps: { disableElevation: true },
          styleOverrides: { root: { textTransform: "none" } },
        },
        MuiCard: { styleOverrides: { root: { backgroundImage: "none" } } },
        MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
      },
    });
  }, [scheme]);

  return (
    <ColorSchemeContext.Provider value={setColorScheme}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ColorSchemeContext.Provider>
  );
}
