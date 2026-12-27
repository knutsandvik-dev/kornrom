// UX-3.2 + UX-4.7: Synkroniser brukerdata og arbeidsflateinnstillinger
// mellom localStorage (rask synkron hurtigbuffer) og katalog.sqlite settings-tabellen
// slik at backup og gjenoppretting inkluderer dem.
import { invoke } from "@tauri-apps/api/core";

export type CatalogSettingKey =
  | "negative_user_presets"
  | "negative_reference_profile"
  | "negative_self_calibration"
  | "export_profiles"
  | "workspace_left_width"
  | "workspace_inspector_width"
  | "workspace_panel_visibility"
  | "editor_mode"
  | "proofing_bg"
  | "filmstrip_visible"
  | "filmstrip_height"
  | "workflow_open"
  | "ui_theme"
  | "ui_theme_accent";

const KEY_MAP: ReadonlyArray<{ db: CatalogSettingKey; local: string; scalar?: boolean }> = [
  { db: "negative_user_presets", local: "kornrom.negative.filmPresets.v1" },
  { db: "negative_reference_profile", local: "kornrom.negative.referenceProfile.v1" },
  { db: "negative_self_calibration", local: "kornrom.negative.selfCalibration.v1" },
  { db: "export_profiles", local: "kornrom.exportProfiles.v1" },
  { db: "workspace_left_width", local: "kornrom.leftWidth.v1", scalar: true },
  { db: "workspace_inspector_width", local: "kornrom.inspectorWidth.v1", scalar: true },
  { db: "workspace_panel_visibility", local: "kornrom.ui13.visibility.v1" },
  { db: "editor_mode", local: "kornrom.ui31.mode.v1", scalar: true },
  { db: "proofing_bg", local: "kornrom.proofingBg.v1", scalar: true },
  { db: "filmstrip_visible", local: "kornrom.filmstrip.visible.v1", scalar: true },
  { db: "filmstrip_height", local: "kornrom.filmstrip.height.v1", scalar: true },
  { db: "workflow_open", local: "kornrom.ui31.open.v1" },
  { db: "ui_theme", local: "kornrom.theme.v1", scalar: true },
  { db: "ui_theme_accent", local: "kornrom.themeAccent.v1", scalar: true },
];

const listeners = new Set<() => void>();

export function onCatalogSettingsSynced(cb: () => void): void {
  listeners.add(cb);
}

/** Skriver til katalog.sqlite i bakgrunnen etter lokal lagring. */
export function persistCatalogSetting(key: CatalogSettingKey, value: string): void {
  const entry = KEY_MAP.find((k) => k.db === key);
  const json = entry?.scalar ? JSON.stringify(value) : value;
  void invoke("save_catalog_setting", { key, json }).catch((err: unknown) => {
    console.warn(`Kunne ikke lagre «${key}» i katalogen`, err);
  });
}

function decodeStored(raw: string, scalar?: boolean): string {
  if (!scalar) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean"
      ? String(parsed)
      : raw;
  } catch {
    return raw;
  }
}

/**
 * Idempotent engangsmigrering og synk ved oppstart:
 * - Hvis katalog.sqlite allerede har en verdi, vinner katalogen (slik at backup-gjenoppretting
 *   alltid tar effekt) og oppdaterer localStorage-bufferen.
 * - Hvis katalog.sqlite mangler nøkkelen, men localStorage har data, kopieres de inn i katalogen.
 */
export async function syncCatalogSettings(): Promise<void> {
  let changed = false;
  for (const entry of KEY_MAP) {
    try {
      const dbValue = await invoke<string | null>("load_catalog_setting", { key: entry.db });
      if (dbValue !== null && dbValue !== undefined) {
        if (dbValue === "null") {
          if (localStorage.getItem(entry.local) !== null) {
            localStorage.removeItem(entry.local);
            changed = true;
          }
        } else {
          const decoded = decodeStored(dbValue, entry.scalar);
          if (localStorage.getItem(entry.local) !== decoded) {
            localStorage.setItem(entry.local, decoded);
            changed = true;
          }
        }
        continue;
      }
      const localValue = localStorage.getItem(entry.local);
      if (localValue !== null && localValue.trim() !== "") {
        const json = entry.scalar ? JSON.stringify(localValue) : localValue;
        await invoke("save_catalog_setting", { key: entry.db, json });
      }
    } catch (err) {
      console.warn(`Synk av kataloginnstilling «${entry.db}» feilet`, err);
    }
  }
  if (changed) {
    for (const cb of listeners) cb();
  }
}
