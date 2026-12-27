/**
 * SKIMRE tema-håndtering:
 * - «dark» («Stille mørkerom», standard)
 * - «vinterlys» («Vinterlys & Nordlys», lyst nordisk tema med 3 valgfrie nordlys-aksenter)
 * Lagres i localStorage (rask synk ved oppstart) og synkes med katalog.sqlite.
 */
import { onCatalogSettingsSynced, persistCatalogSetting } from "../util/catalogSettings";

export type SkimreTheme = "dark" | "vinterlys";
export type SkimreAccent = "emerald" | "fjord" | "polarnatt";

const THEME_KEY = "kornrom.theme.v1";
const ACCENT_KEY = "kornrom.themeAccent.v1";

export function readStoredTheme(): SkimreTheme {
  try {
    return localStorage.getItem(THEME_KEY) === "vinterlys" ? "vinterlys" : "dark";
  } catch {
    return "dark";
  }
}

export function readStoredAccent(): SkimreAccent {
  try {
    const v = localStorage.getItem(ACCENT_KEY);
    return v === "fjord" || v === "polarnatt" ? v : "emerald";
  } catch {
    return "emerald";
  }
}

export function applyTheme(theme: SkimreTheme, accent: SkimreAccent = readStoredAccent()): void {
  const root = document.documentElement;
  if (theme === "vinterlys") {
    root.dataset.theme = "vinterlys";
    root.dataset.accent = accent;
  } else {
    delete root.dataset.theme;
    delete root.dataset.accent;
  }
}

export function saveThemePreference(theme: SkimreTheme, accent: SkimreAccent): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
    localStorage.setItem(ACCENT_KEY, accent);
  } catch { /* valgfri hurtigbuffer */ }
  applyTheme(theme, accent);
  persistCatalogSetting("ui_theme", theme);
  persistCatalogSetting("ui_theme_accent", accent);
}

// Bruk lagret tema umiddelbart ved oppstart og etter katalog-synk.
applyTheme(readStoredTheme(), readStoredAccent());
onCatalogSettingsSynced(() => {
  applyTheme(readStoredTheme(), readStoredAccent());
});
