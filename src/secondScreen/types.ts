import type { DevelopSettings } from "../develop/settings";

export type SecondScreenBg = "dark" | "gray" | "light";

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scaleFactor: number;
  primary: boolean;
}

export interface SecondScreenStatus {
  open: boolean;
  monitorIndex: number | null;
  fullscreen: boolean;
  monitors: MonitorInfo[];
}

export interface SecondScreenFile {
  id: number;
  fileName: string;
  folder: string;
  mtime: number;
  width: number | null;
  height: number | null;
  camera: string | null;
  rating: number;
  flag: number;
  label: string;
  hasEdit: boolean;
  virtualCopyId?: number;
  virtualCopyName?: string;
}

export interface SecondScreenSnapshot {
  mode: "library" | "develop";
  file: SecondScreenFile | null;
  /** Present in develop mode (and optional preview of edits). */
  settings: DevelopSettings | null;
  grainSeed?: number;
  bypass?: boolean;
  /** Optional language sync when main window switches locale. */
  language?: "nb" | "en" | "se";
}

export const SS_BG_KEY = "kornrom.secondScreen.bg.v1";
export const SS_HUD_KEY = "kornrom.secondScreen.hud.v1";
export const EVENT_SS_STATE = "second-screen:state";
export const EVENT_SS_UPDATE = "second-screen:update";
export const EVENT_SS_NAV = "second-screen:nav";
