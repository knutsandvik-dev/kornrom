// Søkespråk (trinn 25).
//
//   lofoten fjell          alle ordene må finnes (filnavn, mappe, kamera eller nøkkelord)
//   "nord norge"           eksakt frase
//   -jul                   utelat bilder som inneholder «jul»
//   ord:familie            nøkkelord (også: nøkkelord:, kw:)
//   kamera:x100            kamera
//   mappe:2024 · fil:img_12
//   år:2024 · år:2019-2021 · år:>2020
//   dato:2024-06 · dato:15.06.2024 · dato:2024-06..2024-08
//   stjerner:3 (minst 3) · stjerner:=5 · stjerner:0 (uten)
//   er:valgt · er:forkastet · er:redigert · er:uredigert · er:uten-ord · er:med-ord
//   farge:rød · farge:ingen
//   type:raw · type:jpeg · type:heic · type:dng
//   format:stående · format:liggende · format:kvadrat
// Alle ledd kan kombineres (OG) og snus med minus: -er:forkastet
import type { FileEntry } from "../api";
import { t } from "../i18n";

export interface Term {
  neg: boolean;
  field: string | null;
  value: string;
}

export interface CompiledQuery {
  test: (f: FileEntry) => boolean;
  /** Ledd som ikke ble forstått (ignoreres). */
  warnings: string[];
  empty: boolean;
}

type Field = "text" | "name" | "folder" | "keyword" | "camera" | "lens" | "iso" | "aperture" | "focal" | "year" | "date" | "rating" | "is" | "label" | "type" | "orient";

const FIELDS: Record<string, Field> = {
  fil: "name", navn: "name", name: "name", file: "name",
  mappe: "folder", folder: "folder",
  ord: "keyword", "nøkkelord": "keyword", nokkelord: "keyword", kw: "keyword", keyword: "keyword", tag: "keyword",
  kamera: "camera", camera: "camera",
  objektiv: "lens", lens: "lens",
  iso: "iso",
  blender: "aperture", f: "aperture", aperture: "aperture",
  brennvidde: "focal", focal: "focal",
  "år": "year", ar: "year", year: "year",
  dato: "date", date: "date",
  stjerner: "rating", stjerne: "rating", rating: "rating", "★": "rating",
  er: "is", is: "is",
  farge: "label", etikett: "label", label: "label", color: "label",
  type: "type", ext: "type",
  format: "orient", orientering: "orient",
};

export const RAW_EXTENSIONS = [
  "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "rwl", "dng",
  "pef", "srw", "3fr", "fff", "iiq", "erf", "mef", "mos", "kdc", "dcr", "x3f",
];
/** Raster scan formats supported by SKIMRE's Rust linear decoder and Negative Lab. */
export const NEGATIVE_RASTER_EXTENSIONS = ["jpg", "jpeg", "png", "tif", "tiff", "webp"];
export const NEGATIVE_ROLL_EXTENSIONS = [...RAW_EXTENSIONS, ...NEGATIVE_RASTER_EXTENSIONS];
const TYPE_GROUPS: Record<string, string[]> = {
  raw: RAW_EXTENSIONS,
  jpeg: ["jpg", "jpeg"],
  jpg: ["jpg", "jpeg"],
  tiff: ["tif", "tiff"],
  tif: ["tif", "tiff"],
  heic: ["heic", "heif", "hif"],
  heif: ["heic", "heif", "hif"],
};
const LABEL_NAMES: Record<string, string> = {
  "rød": "red", rod: "red", red: "red",
  gul: "yellow", yellow: "yellow",
  "grønn": "green", gronn: "green", green: "green",
  "blå": "blue", bla: "blue", blue: "blue",
  lilla: "purple", purple: "purple",
};

const TOKEN = /(-)?(?:([\p{L}★]+)(?::|(?=>=|<=|>|<|=)))?(?:"([^"]*)"?|(\S+))/gu;

export function tokenize(query: string): Term[] {
  const out: Term[] = [];
  for (const m of query.matchAll(TOKEN)) {
    const neg = m[1] === "-";
    const rawField = m[2]?.toLowerCase() ?? null;
    const value = (m[3] ?? m[4] ?? "").trim();
    if (rawField && !(rawField in FIELDS)) {
      // Ukjent felt: hele «felt:verdi» behandles som tekst.
      out.push({ neg, field: null, value: m[0].replace(/^-/, "") });
      continue;
    }
    if (!value || value === "-") continue;
    out.push({ neg, field: rawField, value });
  }
  return out;
}

const ext = (f: FileEntry): string => {
  const i = f.fileName.lastIndexOf(".");
  return i < 0 ? "" : f.fileName.slice(i + 1).toLowerCase();
};
const time = (f: FileEntry): number => (f.capturedAt ?? f.mtime) * 1000;
const isoDate = (f: FileEntry): string => {
  const d = new Date(time(f));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

/** «15.06.2024» → «2024-06-15», «06.2024» → «2024-06». Ellers uendret. */
export function normalizeDate(v: string): string {
  const full = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v);
  if (full) return `${full[3]}-${full[2]!.padStart(2, "0")}-${full[1]!.padStart(2, "0")}`;
  const month = /^(\d{1,2})\.(\d{4})$/.exec(v);
  if (month) return `${month[2]}-${month[1]!.padStart(2, "0")}`;
  return v;
}

type NumTest = (n: number) => boolean;

/** «>=3», «<2», «=5», «2019-2021», «2019..2021». `plain` bestemmer hva et rent tall betyr. */
function numberTest(v: string, plain: (n: number) => NumTest): NumTest | null {
  const cmp = /^(>=|<=|>|<|=)\s*(\d+)$/.exec(v);
  if (cmp) {
    const n = Number(cmp[2]);
    switch (cmp[1]) {
      case ">=": return (x) => x >= n;
      case "<=": return (x) => x <= n;
      case ">": return (x) => x > n;
      case "<": return (x) => x < n;
      default: return (x) => x === n;
    }
  }
  const range = /^(\d+)\s*(?:-|\.\.)\s*(\d+)$/.exec(v);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    return (x) => x >= Math.min(a, b) && x <= Math.max(a, b);
  }
  if (/^\d+$/.test(v)) return plain(Number(v));
  return null;
}

/** «>=3», «<2.8», «=5», «2019-2021», «2019..2021». `plain` bestemmer hva et rent tall betyr. */
function floatTest(v: string, plain: (n: number) => NumTest): NumTest | null {
  const norm = v.replace(",", ".");
  const cmp = /^(>=|<=|>|<|=)\s*(\d+(?:\.\d+)?)$/.exec(norm);
  if (cmp) {
    const n = Number(cmp[2]);
    switch (cmp[1]) {
      case ">=": return (x) => x >= n;
      case "<=": return (x) => x <= n;
      case ">": return (x) => x > n;
      case "<": return (x) => x < n;
      default: return (x) => Math.abs(x - n) < 1e-3;
    }
  }
  const range = /^(\d+(?:\.\d+)?)\s*(?:-|\.\.)\s*(\d+(?:\.\d+)?)$/.exec(norm);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    return (x) => x >= Math.min(a, b) && x <= Math.max(a, b);
  }
  if (/^\d+(?:\.\d+)?$/.test(norm)) return plain(Number(norm));
  return null;
}

const parseNum = (raw: string | number | null | undefined): number | null => {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const m = /\d+(?:[.,]\d+)?/.exec(raw);
  return m ? Number(m[0].replace(",", ".")) : null;
};

type Pred = (f: FileEntry) => boolean;

function compileTerm(t: Term, warnings: string[]): Pred | null {
  const v = t.value.toLowerCase();
  const field: Field = t.field ? (FIELDS[t.field] ?? "text") : "text";
  const warn = (): null => {
    warnings.push(`${t.field}:${t.value}`);
    return null;
  };
  switch (field) {
    case "text":
      return (f) =>
        f.fileName.toLowerCase().includes(v) ||
        f.folder.toLowerCase().includes(v) ||
        (f.camera ?? "").toLowerCase().includes(v) ||
        (f.keywords ?? []).some((k) => k.toLowerCase().includes(v));
    case "name":
      return (f) => f.fileName.toLowerCase().includes(v);
    case "folder":
      return (f) => f.folder.toLowerCase().includes(v);
    case "keyword":
      return (f) => (f.keywords ?? []).some((k) => k.toLowerCase().includes(v));
    case "camera":
      return (f) => (f.camera ?? "").toLowerCase().includes(v);
    case "lens":
      return (f) => (f.lens ?? "").toLowerCase().includes(v);
    case "iso": {
      const test = numberTest(v, (n) => (x) => x >= n);
      return test ? (f) => { const n = parseNum(f.iso); return n !== null && test(n); } : warn();
    }
    case "aperture": {
      const test = floatTest(v.replace(/^f\/?/, ""), (n) => (x) => Math.abs(x - n) < 0.15);
      return test ? (f) => { const n = parseNum(f.aperture); return n !== null && test(n); } : warn();
    }
    case "focal": {
      const test = floatTest(v.replace(/mm$/, ""), (n) => (x) => Math.abs(x - n) < 1.0);
      return test ? (f) => { const n = parseNum(f.focalLength); return n !== null && test(n); } : warn();
    }
    case "year": {
      const test = numberTest(v, (n) => (x) => x === n);
      return test ? (f) => test(new Date(time(f)).getUTCFullYear()) : warn();
    }
    case "date": {
      const parts = v.split("..").map((p) => normalizeDate(p.trim()));
      if (!parts.every((p) => /^\d{4}(-\d{2}(-\d{2})?)?$/.test(p))) return warn();
      const [a, b] = parts as [string, string | undefined];
      if (b === undefined) return (f) => isoDate(f).startsWith(a);
      return (f) => {
        const d = isoDate(f);
        return d.slice(0, a.length) >= a && d.slice(0, b.length) <= b;
      };
    }
    case "rating": {
      const stars = /^★+$/.test(v) ? String(v.length) : v;
      const test = numberTest(stars, (n) => (n === 0 ? (x) => x === 0 : (x) => x >= n));
      return test ? (f) => test(f.rating ?? 0) : warn();
    }
    case "is":
      switch (v) {
        case "valgt": case "pick": case "picked": return (f) => (f.flag ?? 0) > 0;
        case "forkastet": case "reject": case "rejected": return (f) => (f.flag ?? 0) < 0;
        case "uflagget": case "unflagged": return (f) => (f.flag ?? 0) === 0;
        case "redigert": case "edited": return (f) => f.hasEdit;
        case "uredigert": case "unedited": return (f) => !f.hasEdit;
        case "farget": case "merket": case "labeled": return (f) => (f.label ?? "") !== "";
        case "uten-ord": case "untagged": return (f) => (f.keywords ?? []).length === 0;
        case "med-ord": case "tagged": return (f) => (f.keywords ?? []).length > 0;
        default: return warn();
      }
    case "label": {
      if (v === "ingen" || v === "none") return (f) => (f.label ?? "") === "";
      if (v === "alle" || v === "any") return (f) => (f.label ?? "") !== "";
      const id = LABEL_NAMES[v];
      return id ? (f) => f.label === id : warn();
    }
    case "type": {
      const group = TYPE_GROUPS[v] ?? (/^[a-z0-9]{2,5}$/.test(v) ? [v] : null);
      return group ? (f) => group.includes(ext(f)) : warn();
    }
    case "orient": {
      const dims = (f: FileEntry): [number, number] | null => (f.width && f.height ? [f.width, f.height] : null);
      if (["stående", "staende", "portrett", "portrait"].includes(v)) return (f) => { const d = dims(f); return !!d && d[1] > d[0] * 1.01; };
      if (["liggende", "landskap", "landscape"].includes(v)) return (f) => { const d = dims(f); return !!d && d[0] > d[1] * 1.01; };
      if (["kvadrat", "square"].includes(v)) return (f) => { const d = dims(f); return !!d && Math.abs(d[0] - d[1]) <= d[0] * 0.01; };
      return warn();
    }
  }
}

export function compileQuery(query: string): CompiledQuery {
  const warnings: string[] = [];
  const preds: Pred[] = [];
  for (const t of tokenize(query)) {
    const p = compileTerm(t, warnings);
    if (p) preds.push(t.neg ? (f) => !p(f) : p);
  }
  return {
    test: preds.length === 0 ? () => true : (f) => preds.every((p) => p(f)),
    warnings,
    empty: preds.length === 0,
  };
}

export function getQueryHelp(): [string, string][] {
  return [
    [t("qh.text.q"), t("qh.text.d")],
    [t("qh.phrase.q"), t("qh.phrase.d")],
    [t("qh.neg.q"), t("qh.neg.d")],
    [t("qh.kw.q"), t("qh.kw.d")],
    [t("qh.cam.q"), t("qh.cam.d")],
    [t("qh.path.q"), t("qh.path.d")],
    [t("qh.year.q"), t("qh.year.d")],
    [t("qh.date.q"), t("qh.date.d")],
    [t("qh.stars.q"), t("qh.stars.d")],
    [t("qh.is.q"), t("qh.is.d")],
    [t("qh.color.q"), t("qh.color.d")],
    [t("qh.type.q"), t("qh.type.d")],
    [t("qh.orient.q"), t("qh.orient.d")],
  ];
}
/** @deprecated Use `getQueryHelp()` so translations stay fresh across runtime locale changes. */
export const QUERY_HELP: [string, string][] = getQueryHelp();
