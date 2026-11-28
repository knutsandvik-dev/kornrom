// Typer og kall mot Rust-backenden. Frontend sender aldri filstier for lesing – bare ID-er.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface AppInfo {
  name: string;
  version: string;
  os: string;
  arch: string;
  libraw: string;
}

export interface RootInfo {
  id: number;
  path: string;
  name: string;
  includeSubfolders: boolean;
  online: boolean;
  fileCount: number;
}

export interface FolderInfo {
  /** Relativ sti med «/», tom streng = rotmappen. */
  folder: string;
  count: number;
}

export interface FileEntry {
  id: number;
  fileName: string;
  folder: string;
  /** Unix-sekunder (ekte tidspunkt). */
  mtime: number;
  /** Kameraets «veggklokke» kodet som UTC-sekunder – vis med timeZone "UTC". */
  capturedAt: number | null;
  width: number | null;
  height: number | null;
  camera: string | null;
  hasEdit: boolean;
}

export type SortMode = "date" | "name";

export interface AddRootsResult {
  added: RootInfo[];
  skipped: { path: string; reason: string }[];
}

export type ScanPhase = "queued" | "scanning" | "thumbnails" | "done" | "cancelled" | "error";

export interface ScanProgress {
  rootId: number;
  rootName: string;
  phase: ScanPhase;
  currentFolder: string;
  found: number;
  thumbsDone: number;
  thumbsTotal: number;
  message: string | null;
}

export interface LibraryChanged {
  rootId: number;
}

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  libraryOverview: () => invoke<RootInfo[]>("library_overview"),
  listFolders: (rootId: number) => invoke<FolderInfo[]>("list_folders", { rootId }),
  listFiles: (rootId: number, folder: string, recursive: boolean, sort: SortMode) =>
    invoke<FileEntry[]>("list_files", { rootId, folder, recursive, sort }),
  addLibraryRoots: (paths: string[]) => invoke<AddRootsResult>("add_library_roots", { paths }),
  cancelScan: () => invoke<boolean>("cancel_scan"),
};

/** URL til miniatyr via egen protokoll. `v` endres når filen endres, så nettleser-cachen blir riktig. */
export function thumbUrl(file: FileEntry): string {
  return `${convertFileSrc(String(file.id), "thumb")}?v=${file.mtime}`;
}
