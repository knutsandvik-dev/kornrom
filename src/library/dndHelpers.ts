import type { FileEntry } from "../api";
import { getLocale, type Locale } from "../i18n";
import { RAW_EXTENSIONS } from "./query";

export const SKIMRE_FILES_MIME = "application/x-skimre-files";

const RAW_EXT_SET = new Set<string>(["raw", ...RAW_EXTENSIONS]);
const NEGATIVE_SCAN_EXT_SET = new Set<string>(["jpg", "jpeg", "png", "webp"]);
const OTHER_RASTER_EXT_SET = new Set<string>(["tif", "tiff", "heic", "heif", "hif", "bmp", "gif", "avif"]);
const VIDEO_EXT_SET = new Set<string>([
  "mp4", "mov", "m4v", "mkv", "avi", "webm", "mts", "m2ts", "3gp", "wmv", "flv", "mpg", "mpeg",
]);

export interface ClassifiedExternalDrop {
  folders: string[];
  images: string[];
  rawFiles: string[];
  rasterScans: string[];
  parentDirs: string[];
  ignored: string[];
}

/** Parses `application/x-skimre-files` JSON payload into unique positive integer file IDs. */
export function parseDroppedFileIds(raw: string | null | undefined): number[] {
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of parsed) {
      if (typeof item === "number" && Number.isInteger(item) && item > 0 && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  } catch {
    return [];
  }
}

type DragDataLike = Pick<DataTransfer, "types"> & Partial<Pick<DataTransfer, "getData">>;

/** Checks whether an HTML5 drag event carries a Skimre file-ID payload. */
export function hasSkimreFilesPayload(dt: DragDataLike | null | undefined): boolean {
  if (!dt) return false;
  const rawTypes = dt.types as unknown as
    | { length?: number; includes?: (v: string) => boolean; contains?: (v: string) => boolean }
    | undefined;
  if (rawTypes && (rawTypes.length ?? 0) > 0) {
    if (typeof rawTypes.includes === "function") return rawTypes.includes(SKIMRE_FILES_MIME);
    if (typeof rawTypes.contains === "function") return rawTypes.contains(SKIMRE_FILES_MIME);
    return Array.from(dt.types).includes(SKIMRE_FILES_MIME);
  }
  if (typeof dt.getData === "function") {
    return parseDroppedFileIds(dt.getData(SKIMRE_FILES_MIME)).length > 0;
  }
  return false;
}

/** Wires HTML5 `application/x-skimre-files` drag-and-drop highlighting and drop handling onto a list row. */
export function bindSkimreFileDropTarget(
  row: HTMLElement,
  onDropIds: (ids: number[]) => void,
): void {
  row.addEventListener("dragenter", (ev) => {
    if (!hasSkimreFilesPayload(ev.dataTransfer)) return;
    ev.preventDefault();
    row.classList.add("drop-target");
  });
  row.addEventListener("dragover", (ev) => {
    if (!hasSkimreFilesPayload(ev.dataTransfer)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
    row.classList.add("drop-target");
  });
  row.addEventListener("dragleave", (ev) => {
    const related = ev.relatedTarget as Node | null;
    if (related && typeof row.contains === "function" && row.contains(related)) return;
    row.classList.remove("drop-target");
  });
  row.addEventListener("drop", (ev) => {
    row.classList.remove("drop-target");
    if (!hasSkimreFilesPayload(ev.dataTransfer)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ids = parseDroppedFileIds(ev.dataTransfer?.getData(SKIMRE_FILES_MIME));
    if (ids.length > 0) onDropIds(ids);
  });
}

function basenameOf(path: string): string {
  const clean = path.replace(/[/\\]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return sep < 0 ? clean : clean.slice(sep + 1);
}

function extensionOf(path: string): string {
  if (/[/\\]$/.test(path)) return "";
  const base = basenameOf(path);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Extracts the parent directory for both POSIX and Windows paths. */
export function getParentDir(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  const clean = trimmed.replace(/[/\\]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (sep < 0) return "";
  if (sep === 0) return clean.slice(0, 1);
  if (sep === 2 && /^[A-Za-z]:$/.test(clean.slice(0, 2))) {
    return clean.slice(0, 3);
  }
  return clean.slice(0, sep);
}

/** Normalizes a filesystem path for deduplication and catalog comparison. */
export function normalizePathForCompare(path: string): string {
  let norm = path.trim().replaceAll("\\", "/");
  if (norm.length > 1 && !/^[A-Za-z]:\/$/.test(norm)) {
    norm = norm.replace(/\/+$/, "");
  }
  if (/^[A-Za-z]:\//.test(norm) || norm.startsWith("//")) {
    norm = norm.toLowerCase();
  }
  return norm;
}

/** Classifies OS-dropped paths into folders, images (RAW / raster scans), parent dirs, and ignored media. */
export function classifyExternalDropPaths(paths: readonly string[]): ClassifiedExternalDrop {
  const folders: string[] = [];
  const images: string[] = [];
  const rawFiles: string[] = [];
  const rasterScans: string[] = [];
  const parentDirs: string[] = [];
  const ignored: string[] = [];

  const seenPaths = new Set<string>();
  const seenParents = new Set<string>();

  const pushParent = (filePath: string): void => {
    const parent = getParentDir(filePath);
    if (!parent) return;
    const key = normalizePathForCompare(parent);
    if (seenParents.has(key)) return;
    seenParents.add(key);
    parentDirs.push(parent);
  };

  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    const path = raw.trim();
    if (!path) continue;
    const normKey = normalizePathForCompare(path);
    if (seenPaths.has(normKey)) continue;
    seenPaths.add(normKey);

    const ext = extensionOf(path);
    if (RAW_EXT_SET.has(ext)) {
      images.push(path);
      rawFiles.push(path);
      pushParent(path);
    } else if (NEGATIVE_SCAN_EXT_SET.has(ext)) {
      images.push(path);
      rasterScans.push(path);
      pushParent(path);
    } else if (OTHER_RASTER_EXT_SET.has(ext)) {
      images.push(path);
      pushParent(path);
    } else if (VIDEO_EXT_SET.has(ext)) {
      ignored.push(path);
    } else {
      folders.push(path);
    }
  }

  return { folders, images, rawFiles, rasterScans, parentDirs, ignored };
}

/** Matches an external file path against entries in the active root's file list. */
export function findCatalogFileByPath(
  droppedPath: string,
  files: readonly FileEntry[],
  rootPath: string | undefined,
): FileEntry | undefined {
  if (!rootPath) return undefined;
  const target = normalizePathForCompare(droppedPath);
  const baseRoot = normalizePathForCompare(rootPath);
  for (const file of files) {
    const relFolder = file.folder.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    const candidate = relFolder
      ? `${baseRoot}/${relFolder}/${file.fileName}`
      : `${baseRoot}/${file.fileName}`;
    if (normalizePathForCompare(candidate) === target) {
      return file;
    }
  }
  return undefined;
}

export function getDropOverlayText(
  isNegativeLabOpen: boolean,
  locale: Locale = getLocale(),
): { title: string; subtitle: string } {
  if (isNegativeLabOpen) {
    if (locale === "en") {
      return {
        title: "Drop scanned negative here",
        subtitle: "Opens in Negative Lab (JPG, PNG, WebP)",
      };
    }
    if (locale === "se") {
      return {
        title: "Luoit skánnejuvvon negatiivva deike",
        subtitle: "Rahppojuvvo Negatiivalabas (JPG, PNG, WebP)",
      };
    }
    return {
      title: "Slipp skannet negativ her",
      subtitle: "Åpnes i Negativlab (JPG, PNG, WebP)",
    };
  }

  if (locale === "en") {
    return {
      title: "Drop folders or photos here",
      subtitle: "Folders are added to your library",
    };
  }
  if (locale === "se") {
    return {
      title: "Luoit máhpaid dahje govaid deike",
      subtitle: "Máhpat lasihuvvojit girjerádjui",
    };
  }
  return {
    title: "Slipp mapper eller bilder her",
    subtitle: "Mapper legges til i biblioteket",
  };
}

export function dndStatusSelectedFile(fileName: string, locale: Locale = getLocale()): string {
  if (locale === "en") return `Selected “${fileName}” in library`;
  if (locale === "se") return `Válljii «${fileName}» girjerájus`;
  return `Valgte «${fileName}» i biblioteket`;
}

export function dndStatusUnsupportedDrop(locale: Locale = getLocale()): string {
  if (locale === "en") return "No supported image or folder paths were dropped.";
  if (locale === "se") return "Eai doarjjuvvon govat dahje máhpat luoittuvvon.";
  return "Ingen støttede bilde- eller mappestier ble sluppet.";
}

export function dndStatusNegativeRequiresSingleScan(locale: Locale = getLocale()): string {
  if (locale === "en") return "Negative Lab drop supports a single raster scan (JPG, PNG, WebP).";
  if (locale === "se") return "Negatiivalaba doarju ovtta raster-fiilla (JPG, PNG, WebP) hávil.";
  return "Negativlab støtter én skannet rasterfil (JPG, PNG, WebP) om gangen.";
}

export function dndStatusExternalReadErr(err: string, locale: Locale = getLocale()): string {
  if (locale === "en") return `Could not open external file directly: ${err}`;
  if (locale === "se") return `Ii sáhttán rahpat olgguldas fiilla njuolga: ${err}`;
  return `Kunne ikke åpne ekstern fil direkte: ${err}`;
}
