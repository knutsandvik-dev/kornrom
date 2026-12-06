// UI6A: Conservative, presentation-only RAW+JPEG pair detection.
// This module never changes file IDs, marks, edits, paths, or disk contents.
import type { FileEntry } from "../api";

const RAW = new Set([
  "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf",
  "rw2", "rwl", "dng", "pef", "srw", "3fr", "fff", "iiq", "erf", "mef",
  "mos", "kdc", "dcr", "x3f",
]);
const JPEG = new Set(["jpg", "jpeg"]);

export interface RawJpegPair {
  /** File IDs remain separate; RAW is the default presentation representative. */
  raw: FileEntry;
  jpeg: FileEntry;
}
export interface PairDetection {
  pairs: RawJpegPair[];
  /** Includes all unmatched and ambiguous entries. */
  singles: FileEntry[];
  /** Keys with multiple candidates on either side; never auto-paired. */
  ambiguousKeys: string[];
}

type Candidate = { raw: FileEntry[]; jpeg: FileEntry[]; all: FileEntry[] };
function identify(file: FileEntry): { key: string; kind: "raw" | "jpeg" } | null {
  const dot = file.fileName.lastIndexOf(".");
  if (dot <= 0 || dot === file.fileName.length - 1) return null;
  const ext = file.fileName.slice(dot + 1).toLocaleLowerCase("en-US");
  const kind = RAW.has(ext) ? "raw" : JPEG.has(ext) ? "jpeg" : null;
  if (!kind) return null;
  const stem = file.fileName.slice(0, dot).normalize("NFC").toLocaleLowerCase("en-US");
  // Same folder is required. A root identifier is not exposed by FileEntry;
  // callers must only pass entries from a single known library root.
  const folder = file.folder.replace(/\\/g, "/").normalize("NFC").toLocaleLowerCase("en-US");
  return { key: JSON.stringify([folder, stem]), kind };
}

/**
 * Call only on files known to belong to the SAME library root.
 * Never call with listAllFiles() across roots: FileEntry lacks rootId.
 * Ambiguous names (e.g. two RAWs or both JPG and JPEG) remain separate.
 */
export function detectRawJpegPairs(files: readonly FileEntry[]): PairDetection {
  const groups = new Map<string, Candidate>();
  const singles: FileEntry[] = [];
  for (const file of files) {
    const id = identify(file);
    if (!id) { singles.push(file); continue; }
    let group = groups.get(id.key);
    if (!group) {
      group = { raw: [], jpeg: [], all: [] };
      groups.set(id.key, group);
    }
    group[id.kind].push(file);
    group.all.push(file);
  }
  const pairs: RawJpegPair[] = [];
  const ambiguousKeys: string[] = [];
  for (const [key, group] of groups) {
    if (group.raw.length === 1 && group.jpeg.length === 1) {
      pairs.push({ raw: group.raw[0]!, jpeg: group.jpeg[0]! });
    } else {
      singles.push(...group.all);
      if (group.raw.length > 1 || group.jpeg.length > 1) ambiguousKeys.push(key);
    }
  }
  return { pairs, singles, ambiguousKeys };
}