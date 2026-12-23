// Sortering (trinn 25). Skjer i frontend etter filtrering, så den virker likt for mapper,
// samlinger og søk i hele biblioteket. Stabil: like verdier beholder rekkefølgen (nyeste først).
import type { FileEntry } from "../api";
import { getLocale, t } from "../i18n";

export type SortKey =
  | "date-desc"
  | "date-asc"
  | "name-asc"
  | "name-desc"
  | "rating-desc"
  | "label"
  | "edited-first"
  | "modified-desc"
  | "camera"
  | "folder"
  | "size-desc";

export const SORT_OPTIONS: { key: SortKey; readonly label: string }[] = [
  { key: "date-desc", get label() { return t("sort.dateDesc"); } },
  { key: "date-asc", get label() { return t("sort.dateAsc"); } },
  { key: "name-asc", get label() { return t("sort.nameAsc"); } },
  { key: "name-desc", get label() { return t("sort.nameDesc"); } },
  { key: "rating-desc", get label() { return t("sort.ratingDesc"); } },
  { key: "label", get label() { return t("sort.label"); } },
  { key: "edited-first", get label() { return t("sort.editedFirst"); } },
  { key: "modified-desc", get label() { return t("sort.modifiedDesc"); } },
  { key: "camera", get label() { return t("sort.camera"); } },
  { key: "folder", get label() { return t("sort.folder"); } },
  { key: "size-desc", get label() { return t("sort.sizeDesc"); } },
];

const LABEL_ORDER: Record<string, number> = { red: 0, yellow: 1, green: 2, blue: 3, purple: 4 };
let cachedCollatorLocale = "";
let cachedCollator: Intl.Collator | null = null;
function getCollator(): Intl.Collator {
  const loc = getLocale();
  if (!cachedCollator || cachedCollatorLocale !== loc) {
    cachedCollatorLocale = loc;
    cachedCollator = new Intl.Collator(loc, { numeric: true, sensitivity: "base" });
  }
  return cachedCollator;
}

const time = (f: FileEntry): number => f.capturedAt ?? f.mtime;
const byDateDesc = (a: FileEntry, b: FileEntry): number => time(b) - time(a) || getCollator().compare(a.fileName, b.fileName);
const byName = (a: FileEntry, b: FileEntry): number =>
  getCollator().compare(a.fileName, b.fileName) || getCollator().compare(a.folder, b.folder);

const COMPARE: Record<SortKey, (a: FileEntry, b: FileEntry) => number> = {
  "date-desc": byDateDesc,
  "date-asc": (a, b) => time(a) - time(b) || getCollator().compare(a.fileName, b.fileName),
  "name-asc": byName,
  "name-desc": (a, b) => byName(b, a),
  "rating-desc": (a, b) => (b.rating ?? 0) - (a.rating ?? 0) || byDateDesc(a, b),
  label: (a, b) => (LABEL_ORDER[a.label] ?? 9) - (LABEL_ORDER[b.label] ?? 9) || byDateDesc(a, b),
  "edited-first": (a, b) => Number(b.hasEdit) - Number(a.hasEdit) || byDateDesc(a, b),
  "modified-desc": (a, b) => b.mtime - a.mtime || byName(a, b),
  camera: (a, b) => {
    const ca = a.camera ?? "";
    const cb = b.camera ?? "";
    if (!ca !== !cb) return ca ? -1 : 1; // ukjent kamera sist
    return getCollator().compare(ca, cb) || byDateDesc(a, b);
  },
  folder: (a, b) => getCollator().compare(a.folder, b.folder) || byName(a, b),
  "size-desc": (a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) || byDateDesc(a, b),
};

export function isSortKey(v: unknown): v is SortKey {
  return typeof v === "string" && v in COMPARE;
}

/** Returnerer en ny, sortert liste. */
export function sortFiles(files: readonly FileEntry[], key: SortKey): FileEntry[] {
  return [...files].sort(COMPARE[key]);
}
