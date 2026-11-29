// 3D-LUT: .cube-parser, innebygde fargeprofiler (generert i kode – ingen lisensierte filer)
// og et lager som henter importerte LUT-er fra backend og holder dem i minnet.
//
// LUT-er brukes i perseptuelt rom (sRGB-kodet 0–1, etter tonekurven) – samme som de fleste
// kreative .cube-filer for foto/video med Rec.709/sRGB-inndata forventer.

export interface LutData {
  size: number;
  /** RGB float, R raskest, deretter G, så B (som i .cube). Lengde size³ × 3. */
  data: Float32Array;
}

export interface LutInfo {
  id: string;
  name: string;
  builtin: boolean;
}

export const MIN_LUT_SIZE = 2;
export const MAX_LUT_SIZE = 65;
const BUILTIN_SIZE = 33;

// ---------- .cube-parser ----------

export function parseCube(text: string): LutData {
  let size = 0;
  const values: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = (lines[n] ?? "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const head = (parts[0] ?? "").toUpperCase();
    if (/^[A-Z_]/.test(head)) {
      switch (head) {
        case "LUT_3D_SIZE":
          size = Number(parts[1]);
          if (!Number.isInteger(size) || size < MIN_LUT_SIZE || size > MAX_LUT_SIZE) {
            throw new Error(`Ugyldig LUT_3D_SIZE (${parts[1] ?? "mangler"}) – må være ${MIN_LUT_SIZE}–${MAX_LUT_SIZE}`);
          }
          break;
        case "LUT_1D_SIZE":
          throw new Error("1D-LUT støttes ikke – bruk en 3D-LUT (.cube med LUT_3D_SIZE)");
        case "DOMAIN_MIN":
        case "DOMAIN_MAX": {
          const expect = head === "DOMAIN_MIN" ? 0 : 1;
          const ok = parts.slice(1, 4).every((v) => Math.abs(Number(v) - expect) < 1e-6);
          if (!ok) throw new Error(`${head} ${parts.slice(1).join(" ")} støttes ikke (bare 0–1)`);
          break;
        }
        case "LUT_3D_INPUT_RANGE":
          throw new Error("LUT_3D_INPUT_RANGE støttes ikke");
        default:
          break; // TITLE og ukjente nøkkelord ignoreres
      }
      continue;
    }
    if (parts.length < 3) throw new Error(`Linje ${n + 1}: forventet tre tall`);
    for (let i = 0; i < 3; i++) {
      const v = Number(parts[i]);
      if (!Number.isFinite(v)) throw new Error(`Linje ${n + 1}: «${parts[i] ?? ""}» er ikke et tall`);
      values.push(v);
    }
  }
  if (size === 0) throw new Error("Mangler LUT_3D_SIZE");
  const expected = size * size * size * 3;
  if (values.length !== expected) {
    throw new Error(`Feil antall verdier: ${values.length / 3} rader, forventet ${size ** 3}`);
  }
  return { size, data: Float32Array.from(values) };
}

// ---------- Innebygde fargeprofiler ----------
//
// Hver profil roterer og skalerer krominans (YCbCr) avhengig av fargetone.
// Nøytrale farger (grå) er alltid uendret – fargebalansen styres av hvitbalanse og splitt-toning.
// Vinkler i YCbCr-planet (atan2(Cr, Cb)): magenta ≈ 50°, rød ≈ 103°, hud ≈ 128°, oransje ≈ 138°,
// gul ≈ 175°, løvverk ≈ 199°, grønn ≈ 230°, cyan ≈ 283°, himmel ≈ 325°, blå ≈ 355°.

interface HueBand {
  /** Senter (grader). */
  hue: number;
  /** Halv bredde (grader) – effekten faller mykt til 0 her. */
  width: number;
  /** Rotasjon av fargetonen (grader). */
  shift: number;
  /** Metningsfaktor (1 = uendret). */
  sat: number;
}

interface BuiltinProfile {
  id: string;
  name: string;
  globalSat: number;
  bands: HueBand[];
}

const BUILTIN_PROFILES: BuiltinProfile[] = [
  {
    id: "builtin:portrett",
    name: "Kornrom – Portrett",
    globalSat: 0.95,
    bands: [
      { hue: 120, width: 45, shift: 6, sat: 0.92 }, // hud mot gylden, litt dempet
      { hue: 210, width: 50, shift: -14, sat: 0.82 }, // grønt mot oliven
      { hue: 340, width: 45, shift: -10, sat: 0.9 }, // blått mot cyan, dempet
    ],
  },
  {
    id: "builtin:hverdag",
    name: "Kornrom – Hverdag",
    globalSat: 1.04,
    bands: [
      { hue: 103, width: 40, shift: 8, sat: 1.1 }, // rødt mot oransje
      { hue: 175, width: 40, shift: 0, sat: 1.1 }, // varme gule
      { hue: 215, width: 45, shift: -12, sat: 1.0 }, // grønt mot gult
      { hue: 335, width: 45, shift: -12, sat: 1.12 }, // himmel mot cyan
    ],
  },
  {
    id: "builtin:kunstlys",
    name: "Kornrom – Kunstlys",
    globalSat: 0.97,
    bands: [
      { hue: 110, width: 45, shift: -6, sat: 1.06 }, // rødt mot magenta
      { hue: 230, width: 50, shift: 18, sat: 0.85 }, // grønt mot cyan, dempet
      { hue: 320, width: 50, shift: -8, sat: 1.1 }, // blått mot cyan, kraftig
    ],
  },
  {
    id: "builtin:dias",
    name: "Kornrom – Dias",
    globalSat: 1.08,
    bands: [
      { hue: 103, width: 40, shift: -4, sat: 1.15 }, // dype røde
      { hue: 220, width: 50, shift: 6, sat: 1.15 }, // friske grønne
      { hue: 345, width: 45, shift: 8, sat: 1.2 }, // dyp blå himmel
    ],
  },
];

const LR = 0.2126;
const LG = 0.7152;
const LB = 0.0722;

function bandWeight(hueDeg: number, band: HueBand): number {
  let d = Math.abs(hueDeg - band.hue) % 360;
  if (d > 180) d = 360 - d;
  if (d >= band.width) return 0;
  return 0.5 + 0.5 * Math.cos((Math.PI * d) / band.width);
}

function applyProfile(profile: BuiltinProfile, r: number, g: number, b: number): [number, number, number] {
  const y = LR * r + LG * g + LB * b;
  let cb = (b - y) / 1.8556;
  let cr = (r - y) / 1.5748;
  const chroma = Math.hypot(cb, cr);
  if (chroma > 1e-6) {
    const hue = ((Math.atan2(cr, cb) * 180) / Math.PI + 360) % 360;
    let shift = 0;
    let sat = profile.globalSat;
    for (const band of profile.bands) {
      const w = bandWeight(hue, band);
      shift += band.shift * w;
      sat *= 1 + (band.sat - 1) * w;
    }
    // Svært umettede farger røres mindre (unngår fargestøy i nesten-grå områder).
    const protect = Math.min(1, chroma / 0.04);
    const angle = ((shift * protect) * Math.PI) / 180;
    const s = 1 + (sat - 1) * protect;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const ncb = (cb * cos - cr * sin) * s;
    const ncr = (cb * sin + cr * cos) * s;
    cb = ncb;
    cr = ncr;
  }
  const nr = y + 1.5748 * cr;
  const nb = y + 1.8556 * cb;
  const ng = (y - LR * nr - LB * nb) / LG;
  return [clamp01(nr), clamp01(ng), clamp01(nb)];
}

export function generateBuiltin(id: string, size = BUILTIN_SIZE): LutData {
  const profile = BUILTIN_PROFILES.find((p) => p.id === id);
  if (!profile) throw new Error(`Ukjent innebygd LUT «${id}»`);
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const [r, g, b] = applyProfile(profile, ri / (size - 1), gi / (size - 1), bi / (size - 1));
        data[i++] = r;
        data[i++] = g;
        data[i++] = b;
      }
    }
  }
  return { size, data };
}

export const BUILTIN_LUTS: readonly LutInfo[] = BUILTIN_PROFILES.map((p) => ({ id: p.id, name: p.name, builtin: true }));

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

// ---------- Lager ----------

export interface LutBackend {
  listLuts(): Promise<{ id: string; name: string }[]>;
  loadLut(id: string): Promise<string>;
}

export class LutStore {
  private readonly cache = new Map<string, Promise<LutData>>();
  private imported: LutInfo[] = [];

  constructor(private readonly backend: LutBackend) {}

  async refresh(): Promise<LutInfo[]> {
    const list = await this.backend.listLuts();
    this.imported = list.map((l) => ({ ...l, builtin: false }));
    return this.list();
  }

  list(): LutInfo[] {
    return [...BUILTIN_LUTS, ...this.imported];
  }

  name(id: string): string {
    return this.list().find((l) => l.id === id)?.name ?? id;
  }

  /** Henter (og bufrer) LUT-data. Feil bufres ikke, så en ny import kan prøves igjen. */
  get(id: string): Promise<LutData> {
    const cached = this.cache.get(id);
    if (cached) return cached;
    const promise = id.startsWith("builtin:")
      ? Promise.resolve().then(() => generateBuiltin(id))
      : this.backend.loadLut(id).then(parseCube);
    this.cache.set(id, promise);
    promise.catch(() => this.cache.delete(id));
    return promise;
  }
}
