// Presets: fem innebygde filmpresets (JSON i denne mappen) + brukerens egne (lagret i katalogen).
import { extractLook, sanitizeLook, type DevelopSettings, type Look } from "../develop/settings";
import { t } from "../i18n";
import dias100 from "./dias-100.json";
import hverdag200 from "./hverdag-200.json";
import kunstlys800 from "./kunstlys-800.json";
import portrett400 from "./portrett-400.json";
import sh400 from "./sh-400-push.json";
import shNouvelleVague from "./sh-nouvelle-vague.json";
import shFilmNoir from "./sh-film-noir.json";
import shTrix800 from "./sh-trix-800.json";
import shTrix1600 from "./sh-trix-1600.json";
import shTrix3200 from "./sh-trix-3200.json";
import shHp5800 from "./sh-hp5-800.json";
import shHp51600 from "./sh-hp5-1600.json";
import shHp53200 from "./sh-hp5-3200.json";
import cineStill800t from "./cine-still-800t.json";
import cineStill400d from "./cine-still-400d.json";
import cineWongKarWai from "./cine-wong-kar-wai.json";
import cineNordic from "./cine-nordic.json";
import cineTealOrange from "./cine-teal-orange.json";
import cine70sWarm from "./cine-70s-warm.json";

export interface Preset {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  look: Look;
}

export interface PresetBackend {
  loadUserPresets(): Promise<string | null>;
  saveUserPresets(json: string): Promise<void>;
}

const USER_FORMAT = "kornrom-presets";
const USER_VERSION = 1;
const MAX_NAME = 60;
const MAX_USER_PRESETS = 200;

function fromJson(raw: unknown, builtin: boolean): Preset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.name !== "string") return null;
  const name = r.name.trim().slice(0, MAX_NAME);
  if (!name) return null;
  return {
    id: r.id,
    name,
    description: typeof r.description === "string" ? r.description.slice(0, 300) : "",
    builtin,
    look: sanitizeLook(r.look),
  };
}

export const BUILTIN_PRESETS: readonly Preset[] = [
  portrett400,
  hverdag200,
  kunstlys800,
  dias100,
  sh400,
  shNouvelleVague,
  shFilmNoir,
  shTrix800,
  shTrix1600,
  shTrix3200,
  shHp5800,
  shHp51600,
  shHp53200,
  cineStill800t,
  cineStill400d,
  cineWongKarWai,
  cineNordic,
  cineTealOrange,
  cine70sWarm,
]
  .map((p) => fromJson(p, true))
  .filter((p): p is Preset => p !== null);

export class PresetStore {
  private user: Preset[] = [];

  constructor(private readonly backend: PresetBackend) {}

  /** Leser brukerens presets. Ødelagt fil gir tom liste (og kastes ikke – den overskrives først ved lagring). */
  async load(): Promise<Preset[]> {
    const json = await this.backend.loadUserPresets();
    this.user = [];
    if (json) {
      try {
        const doc: unknown = JSON.parse(json);
        const list = (doc as { presets?: unknown } | null)?.presets;
        if (Array.isArray(list)) {
          this.user = list.map((p) => fromJson(p, false)).filter((p): p is Preset => p !== null);
        }
      } catch {
        this.user = [];
      }
    }
    return this.all();
  }

  all(): Preset[] {
    return [...BUILTIN_PRESETS, ...this.user];
  }

  get(id: string): Preset | undefined {
    return this.all().find((p) => p.id === id);
  }

  /** Lagrer gjeldende look som ny preset (eller overskriver en egen preset med samme navn). */
  async saveCurrent(name: string, settings: DevelopSettings): Promise<Preset> {
    const clean = name.trim().slice(0, MAX_NAME);
    if (!clean) throw new Error(t("preset.err.needName"));
    if (BUILTIN_PRESETS.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(t("preset.err.builtinClash", { name: clean }));
    }
    const existing = this.user.find((p) => p.name.toLowerCase() === clean.toLowerCase());
    const preset: Preset = {
      id: existing?.id ?? `user-${Date.now().toString(36)}`,
      name: clean,
      description: t("preset.userDesc"),
      builtin: false,
      look: extractLook(settings),
    };
    const next = existing ? this.user.map((p) => (p.id === existing.id ? preset : p)) : [...this.user, preset];
    if (next.length > MAX_USER_PRESETS) throw new Error(t("preset.err.max", { max: MAX_USER_PRESETS }));
    await this.persist(next);
    return preset;
  }

  async remove(id: string): Promise<void> {
    await this.persist(this.user.filter((p) => p.id !== id));
  }

  private async persist(next: Preset[]): Promise<void> {
    const doc = {
      format: USER_FORMAT,
      version: USER_VERSION,
      presets: next.map(({ id, name, description, look }) => ({ id, name, description, look })),
    };
    await this.backend.saveUserPresets(JSON.stringify(doc));
    this.user = next;
  }
}
