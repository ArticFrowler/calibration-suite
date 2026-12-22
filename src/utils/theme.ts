/**
 * Applies the Appearance settings to the page by setting CSS variables and data attributes
 * on <html>. The variables are defined in App.css.
 */
import { AppSettings } from "../types/metrology";

type Scale = [string, string, string, string, string, string, string, string, string, string, string];

/** Accent palettes, 50 → 950 (Tailwind's colours). */
export const ACCENTS: Record<AppSettings["accent"], Scale> = {
  Indigo: ["#eef2ff", "#e0e7ff", "#c7d2fe", "#a5b4fc", "#818cf8", "#6366f1", "#4f46e5", "#4338ca", "#3730a3", "#312e81", "#1e1b4b"],
  Blue: ["#eff6ff", "#dbeafe", "#bfdbfe", "#93c5fd", "#60a5fa", "#3b82f6", "#2563eb", "#1d4ed8", "#1e40af", "#1e3a8a", "#172554"],
  Teal: ["#f0fdfa", "#ccfbf1", "#99f6e4", "#5eead4", "#2dd4bf", "#14b8a6", "#0d9488", "#0f766e", "#115e59", "#134e4a", "#042f2e"],
  Violet: ["#f5f3ff", "#ede9fe", "#ddd6fe", "#c4b5fd", "#a78bfa", "#8b5cf6", "#7c3aed", "#6d28d9", "#5b21b6", "#4c1d95", "#2e1065"],
  Orange: ["#fff7ed", "#ffedd5", "#fed7aa", "#fdba74", "#fb923c", "#f97316", "#ea580c", "#c2410c", "#9a3412", "#7c2d12", "#431407"],
};

const STEPS = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"];

export const FONTS: Record<AppSettings["fontFamily"], string> = {
  System: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  Rounded: '"Nunito", "Varela Round", ui-rounded, ui-sans-serif, system-ui, sans-serif',
  Serif: 'ui-serif, Georgia, Cambria, "Times New Roman", serif',
  Mono: 'ui-monospace, "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace',
};

/** Resolves "System" to light or dark using the OS setting. */
export function effectiveTheme(theme: AppSettings["theme"]): "dark" | "light" {
  if (theme !== "System") return theme === "Light" ? "light" : "dark";
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function applyAppearance(s: AppSettings): void {
  const root = document.documentElement;
  const theme = effectiveTheme(s.theme);
  root.dataset.theme = theme;
  root.dataset.bold = String(s.boldText);
  root.dataset.reduceMotion = String(s.reduceMotion);
  root.style.setProperty("--app-scale", String(s.textScale));
  root.style.setProperty("--app-font", FONTS[s.fontFamily]);

  // On a light background the pale accent shades (used for accent text) would be unreadable,
  // so light mode uses the darker half of the palette for them.
  const palette = ACCENTS[s.accent];
  STEPS.forEach((step, i) => {
    let idx = i;
    if (theme === "light" && i >= 1 && i <= 4) idx = 9 - i; // 100→800, 200→700, 300→600, 400→500
    root.style.setProperty(`--accent-${step}`, palette[idx]);
  });
}
