// UX-3.2: Synkroniser brukerdata (Negativlab-presets, referanseprofiler, eksportprofiler)
// mellom localStorage (rask synkron hurtigbuffer) og katalog.sqlite settings-tabellen
// slik at backup og gjenoppretting alltid inkluderer dem.
import { invoke } from "@tauri-apps/api/core";

export type CatalogSettingKey =
  | "negative_user_presets"
  | "negative_reference_profile"
  | "export_profiles";

const KEY_MAP: ReadonlyArray<{ db: CatalogSettingKey; local: string }> = [
  { db: "negative_user_presets", local: "kornrom.negative.filmPresets.v1" },
  { db: "negative_reference_profile", local: "kornrom.negative.referenceProfile.v1" },
  { db: "export_profiles", local: "kornrom.exportProfiles.v1" },
];

const listeners = new Set<() => void>();

export function onCatalogSettingsSynced(cb: () => void): void {
  listeners.add(cb);
}

/** Skriver til katalog.sqlite i bakgrunnen etter lokal lagring. */
export function persistCatalogSetting(key: CatalogSettingKey, json: string): void {
  void invoke("save_catalog_setting", { key, json }).catch((err: unknown) => {
    console.warn(`Kunne ikke lagre «${key}» i katalogen`, err);
  });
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
        } else if (localStorage.getItem(entry.local) !== dbValue) {
          localStorage.setItem(entry.local, dbValue);
          changed = true;
        }
        continue;
      }
      const localValue = localStorage.getItem(entry.local);
      if (localValue !== null && localValue.trim() !== "") {
        await invoke("save_catalog_setting", { key: entry.db, json: localValue });
      }
    } catch (err) {
      console.warn(`Synk av kataloginnstilling «${entry.db}» feilet`, err);
    }
  }
  if (changed) {
    for (const cb of listeners) cb();
  }
}
