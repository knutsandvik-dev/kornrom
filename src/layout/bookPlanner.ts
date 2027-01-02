// Lysbord / bokplan: plasser bilder i en bok (forside, rygg, oppslag, bakside) før layout.
// Bilder som ligger på lysbordet (utenfor boken) blir ikke med.
import "./bookPlanner.css";

import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { thumbUrl, type FileEntry } from "../api";
import { exportFiles } from "../develop/batchExport";
import { getLocale } from "../i18n";

// ---------------------------------------------------------------------------
// Datamodell (ren logikk – testbar uten DOM)
// ---------------------------------------------------------------------------

export const MAX_PER_PAGE = 4;

export type PaperKind = "matte150" | "silk170" | "gloss200" | "fineart250";
export type CoverKind = "soft" | "hard";
export type PageNumPos = "outer_bottom" | "center_bottom" | "outer_top";
export type SharpenLevel = "off" | "low" | "standard" | "high";

export interface BookSettings {
  paperId: string;
  paper: PaperKind;
  cover: CoverKind;
  /** Manuell ryggbredde i mm (null = beregnes automatisk). */
  spineMm: number | null;
  pageNumbers: boolean;
  pageNumberPos: PageNumPos;
  sharpening: SharpenLevel;
  fullBleed: boolean;
}

export interface BookSpread {
  left: number[];
  right: number[];
  /** Bilde som går over ryggen (over begge sider). */
  span: number | null;
  leftTpl?: string;
  rightTpl?: string;
}

export interface BookPlan {
  version: 1;
  front: number[];
  back: number[];
  frontTpl?: string;
  backTpl?: string;
  /** Bilde som går rundt hele omslaget (bakside + rygg + forside). */
  wrap: number | null;
  spreads: BookSpread[];
  settings?: BookSettings;
}

export type PageRef =
  | { zone: "front" }
  | { zone: "back" }
  | { zone: "left"; spread: number }
  | { zone: "right"; spread: number };

export type DropZone =
  | { zone: "front"; index?: number }
  | { zone: "back"; index?: number }
  | { zone: "wrap" }
  | { zone: "left"; spread: number; index?: number }
  | { zone: "right"; spread: number; index?: number }
  | { zone: "span"; spread: number }
  | { zone: "spread"; spread: number }
  | { zone: "table" };

/** Antall bilderammer for en sidemal ("auto" = inntil 4). */
export type CapacityFn = (tpl: string | undefined) => number;
const defaultCapacity: CapacityFn = (tpl) => (!tpl || tpl === "auto" ? MAX_PER_PAGE : MAX_PER_PAGE);

export function defaultSettings(paperId = "a4"): BookSettings {
  return {
    paperId,
    paper: "silk170",
    cover: "soft",
    spineMm: null,
    pageNumbers: true,
    pageNumberPos: "outer_bottom",
    sharpening: "standard",
    fullBleed: false,
  };
}

export function emptyPlan(spreads = 4): BookPlan {
  return {
    version: 1,
    front: [],
    back: [],
    wrap: null,
    spreads: Array.from({ length: Math.max(1, spreads) }, () => ({ left: [], right: [], span: null })),
  };
}

export function clonePlan(p: BookPlan): BookPlan {
  return {
    version: 1,
    front: [...p.front],
    back: [...p.back],
    frontTpl: p.frontTpl,
    backTpl: p.backTpl,
    wrap: p.wrap,
    spreads: p.spreads.map((s) => ({ left: [...s.left], right: [...s.right], span: s.span, leftTpl: s.leftTpl, rightTpl: s.rightTpl })),
    settings: p.settings ? { ...p.settings } : undefined,
  };
}

const PAPERS: PaperKind[] = ["matte150", "silk170", "gloss200", "fineart250"];
const POSITIONS: PageNumPos[] = ["outer_bottom", "center_bottom", "outer_top"];
const SHARPEN: SharpenLevel[] = ["off", "low", "standard", "high"];

export function sanitizeSettings(raw: unknown, paperId = "a4"): BookSettings {
  const d = defaultSettings(paperId);
  if (!raw || typeof raw !== "object") return d;
  const r = raw as Record<string, unknown>;
  if (typeof r.paperId === "string" && r.paperId.length <= 40) d.paperId = r.paperId;
  if (PAPERS.includes(r.paper as PaperKind)) d.paper = r.paper as PaperKind;
  if (r.cover === "soft" || r.cover === "hard") d.cover = r.cover;
  if (typeof r.spineMm === "number" && Number.isFinite(r.spineMm)) d.spineMm = Math.min(120, Math.max(1, r.spineMm));
  if (typeof r.pageNumbers === "boolean") d.pageNumbers = r.pageNumbers;
  if (POSITIONS.includes(r.pageNumberPos as PageNumPos)) d.pageNumberPos = r.pageNumberPos as PageNumPos;
  if (SHARPEN.includes(r.sharpening as SharpenLevel)) d.sharpening = r.sharpening as SharpenLevel;
  if (typeof r.fullBleed === "boolean") d.fullBleed = r.fullBleed;
  return d;
}

export function sanitizePlan(raw: unknown): BookPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ids = (v: unknown): number[] =>
    Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x > 0).slice(0, MAX_PER_PAGE) : [];
  const one = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
  const tpl = (v: unknown): string | undefined => (typeof v === "string" && /^[a-z0-9_]{1,24}$/.test(v) ? v : undefined);
  const spreads = Array.isArray(r.spreads)
    ? r.spreads.slice(0, 200).map((s) => {
        const o = (s ?? {}) as Record<string, unknown>;
        return { left: ids(o.left), right: ids(o.right), span: one(o.span), leftTpl: tpl(o.leftTpl), rightTpl: tpl(o.rightTpl) };
      })
    : [];
  const plan: BookPlan = {
    version: 1,
    front: ids(r.front),
    back: ids(r.back),
    frontTpl: tpl(r.frontTpl),
    backTpl: tpl(r.backTpl),
    wrap: one(r.wrap),
    spreads,
    settings: r.settings ? sanitizeSettings(r.settings) : undefined,
  };
  if (plan.spreads.length === 0) plan.spreads.push({ left: [], right: [], span: null });
  // Et bilde kan bare ligge ett sted.
  const seen = new Set<number>();
  const keep = (id: number | null): number | null => {
    if (id === null || seen.has(id)) return null;
    seen.add(id);
    return id;
  };
  plan.wrap = keep(plan.wrap);
  plan.front = plan.front.filter((id) => keep(id) !== null);
  plan.back = plan.back.filter((id) => keep(id) !== null);
  for (const s of plan.spreads) {
    s.span = keep(s.span);
    s.left = s.left.filter((id) => keep(id) !== null);
    s.right = s.right.filter((id) => keep(id) !== null);
  }
  return plan;
}

export function placedIds(p: BookPlan): Set<number> {
  const out = new Set<number>([...p.front, ...p.back]);
  if (p.wrap !== null) out.add(p.wrap);
  for (const s of p.spreads) {
    s.left.forEach((id) => out.add(id));
    s.right.forEach((id) => out.add(id));
    if (s.span !== null) out.add(s.span);
  }
  return out;
}

/** Fjerner bildet fra boken (det havner på lysbordet). */
export function removeFromPlan(p: BookPlan, id: number): void {
  const drop = (arr: number[]): void => {
    const i = arr.indexOf(id);
    if (i >= 0) arr.splice(i, 1);
  };
  drop(p.front);
  drop(p.back);
  if (p.wrap === id) p.wrap = null;
  for (const s of p.spreads) {
    drop(s.left);
    drop(s.right);
    if (s.span === id) s.span = null;
  }
}

export function pageTemplate(p: BookPlan, ref: PageRef): string | undefined {
  if (ref.zone === "front") return p.frontTpl;
  if (ref.zone === "back") return p.backTpl;
  const s = p.spreads[ref.spread];
  return ref.zone === "left" ? s?.leftTpl : s?.rightTpl;
}

export function pagePhotos(p: BookPlan, ref: PageRef): number[] | null {
  if (ref.zone === "front") return p.front;
  if (ref.zone === "back") return p.back;
  const s = p.spreads[ref.spread];
  if (!s) return null;
  return ref.zone === "left" ? s.left : s.right;
}

function insertAt(arr: number[], id: number, cap: number, index?: number): boolean {
  if (arr.length >= cap) return false;
  const i = index === undefined ? arr.length : Math.max(0, Math.min(arr.length, index));
  arr.splice(i, 0, id);
  return true;
}

/**
 * Plasserer et bilde. Returnerer `false` hvis målet er fullt (bildet blir da liggende der det var).
 * Et bilde over ryggen erstatter eventuelle bilder på de to sidene (de flyttes til lysbordet).
 */
export function placePhoto(p: BookPlan, id: number, target: DropZone, capacity: CapacityFn = defaultCapacity): boolean {
  const before = clonePlan(p);
  removeFromPlan(p, id);
  let ok = true;
  switch (target.zone) {
    case "table":
      break;
    case "front":
    case "back": {
      if (p.wrap !== null) p.wrap = null;
      const arr = target.zone === "front" ? p.front : p.back;
      ok = insertAt(arr, id, capacity(target.zone === "front" ? p.frontTpl : p.backTpl), target.index);
      break;
    }
    case "wrap":
      p.wrap = id;
      p.front = [];
      p.back = [];
      break;
    case "left":
    case "right": {
      const s = p.spreads[target.spread];
      if (!s) { ok = false; break; }
      if (s.span !== null) s.span = null;
      const tpl = target.zone === "left" ? s.leftTpl : s.rightTpl;
      ok = insertAt(target.zone === "left" ? s.left : s.right, id, capacity(tpl), target.index);
      break;
    }
    case "span": {
      const s = p.spreads[target.spread];
      if (!s) { ok = false; break; }
      s.span = id;
      s.left = [];
      s.right = [];
      break;
    }
    case "spread": {
      const s = p.spreads[target.spread];
      if (!s || s.span !== null) { ok = false; break; }
      ok = insertAt(s.left, id, capacity(s.leftTpl)) || insertAt(s.right, id, capacity(s.rightTpl));
      break;
    }
  }
  if (!ok) {
    // Rull tilbake hele flyttingen.
    Object.assign(p, before);
  }
  return ok;
}

/** Setter sidemal; bilder som ikke får plass flyttes til lysbordet. Returnerer antall flyttet. */
export function setPageTemplate(p: BookPlan, ref: PageRef, tpl: string, capacity: CapacityFn = defaultCapacity): number {
  const photos = pagePhotos(p, ref);
  if (!photos) return 0;
  if (ref.zone === "front") p.frontTpl = tpl;
  else if (ref.zone === "back") p.backTpl = tpl;
  else {
    const s = p.spreads[ref.spread]!;
    if (s.span !== null) { s.span = null; }
    if (ref.zone === "left") s.leftTpl = tpl; else s.rightTpl = tpl;
  }
  if ((ref.zone === "front" || ref.zone === "back") && p.wrap !== null) p.wrap = null;
  const cap = capacity(tpl);
  const overflow = photos.length > cap ? photos.splice(cap) : [];
  return overflow.length;
}

/** Fordeler bilder (i rekkefølge) på tomme sider; lager nye oppslag ved behov. */
export function autoDistribute(p: BookPlan, ids: number[], perPage = 1, capacity: CapacityFn = defaultCapacity): number {
  const placed = placedIds(p);
  const queue = ids.filter((id) => !placed.has(id));
  let n = 0;
  const take = (arr: number[], tpl: string | undefined): void => {
    const limit = Math.min(perPage, capacity(tpl));
    while (arr.length < limit && queue.length) {
      arr.push(queue.shift()!);
      n++;
    }
  };
  if (p.wrap === null && p.front.length === 0 && queue.length) take(p.front, p.frontTpl);
  for (const s of p.spreads) {
    if (!queue.length) break;
    if (s.span !== null) continue;
    if (s.left.length === 0) take(s.left, s.leftTpl);
    if (s.right.length === 0) take(s.right, s.rightTpl);
  }
  let guard = 0;
  while (queue.length && guard++ < 1000) {
    const s: BookSpread = { left: [], right: [], span: null };
    take(s.left, undefined);
    take(s.right, undefined);
    p.spreads.push(s);
  }
  return n;
}

/** Papirtykkelse per blad (mm) – omtrentlige verdier for vanlig bokpapir. */
const CALIPER_MM: Record<PaperKind, number> = { matte150: 0.14, silk170: 0.15, gloss200: 0.18, fineart250: 0.28 };

/** Beregnet ryggbredde i mm for innmatsidene + omslag. */
export function computeSpineMm(innerPages: number, paper: PaperKind, cover: CoverKind): number {
  const leaves = Math.ceil(Math.max(0, innerPages) / 2);
  const block = leaves * CALIPER_MM[paper];
  const extra = cover === "hard" ? 6 : 0.5;
  return Math.round((block + extra) * 10) / 10;
}

export interface PlannedPage {
  kind: "front" | "back" | "inner";
  /** Sidenummer for innmatsider (1-basert). */
  number?: number;
  photos: number[];
  tpl?: string;
  /** Bilde som fortsetter over ryggen: hvilken halvdel denne siden viser. */
  spanPhoto?: number;
  spanSide?: "left" | "right";
  /** Del av omslagsbilde (bakside = venstre del, forside = høyre del). */
  wrapPhoto?: number;
}

/** Sider i lesrekkefølge: forside, innmat (venstre/høyre per oppslag), bakside. */
export function planToPageList(p: BookPlan): PlannedPage[] {
  const pages: PlannedPage[] = [];
  pages.push(p.wrap !== null ? { kind: "front", photos: [], wrapPhoto: p.wrap } : { kind: "front", photos: [...p.front], tpl: p.frontTpl });
  let n = 1;
  for (const s of p.spreads) {
    if (s.span !== null) {
      pages.push({ kind: "inner", number: n++, photos: [], spanPhoto: s.span, spanSide: "left" });
      pages.push({ kind: "inner", number: n++, photos: [], spanPhoto: s.span, spanSide: "right" });
    } else {
      pages.push({ kind: "inner", number: n++, photos: [...s.left], tpl: s.leftTpl });
      pages.push({ kind: "inner", number: n++, photos: [...s.right], tpl: s.rightTpl });
    }
  }
  pages.push(p.wrap !== null ? { kind: "back", photos: [], wrapPhoto: p.wrap } : { kind: "back", photos: [...p.back], tpl: p.backTpl });
  return pages;
}

export interface Rect { x: number; y: number; w: number; h: number }

/** Enkle bilderammer (andeler 0–1) for 1–4 bilder på en side (brukes for «auto»). */
export function frameRects(count: number, landscape: boolean, margin = 0.06, gap = 0.03): Rect[] {
  const m = margin;
  const inner = 1 - 2 * m;
  if (count <= 1) return [{ x: m, y: m, w: inner, h: inner }];
  if (count === 2) {
    return landscape
      ? [{ x: m, y: m, w: (inner - gap) / 2, h: inner }, { x: m + (inner + gap) / 2, y: m, w: (inner - gap) / 2, h: inner }]
      : [{ x: m, y: m, w: inner, h: (inner - gap) / 2 }, { x: m, y: m + (inner + gap) / 2, w: inner, h: (inner - gap) / 2 }];
  }
  const half = (inner - gap) / 2;
  if (count === 3) {
    return [
      { x: m, y: m, w: inner, h: half },
      { x: m, y: m + half + gap, w: half, h: half },
      { x: m + half + gap, y: m + half + gap, w: half, h: half },
    ];
  }
  return [
    { x: m, y: m, w: half, h: half },
    { x: m + half + gap, y: m, w: half, h: half },
    { x: m, y: m + half + gap, w: half, h: half },
    { x: m + half + gap, y: m + half + gap, w: half, h: half },
  ];
}

function xmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Bygger et Scribus 1.5-dokument (.sla) med én side per bokside og bilderammer som peker på
 * de eksporterte bildene (relative stier). Bilder over ryggen legges som rammer som går ut over
 * sidekanten på begge sider.
 */
export function buildScribusSla(
  pages: PlannedPage[],
  imagePath: (id: number) => string | null,
  pageWmm: number,
  pageHmm: number,
  title: string,
  rectsFor: (page: PlannedPage) => Rect[] = (pg) => frameRects(pg.photos.length, pageWmm > pageHmm),
): string {
  const pt = (mm: number): number => Math.round((mm * 72 / 25.4) * 1000) / 1000;
  const W = pt(pageWmm);
  const H = pt(pageHmm);
  const GAP = 40;
  const X0 = 100;
  const Y0 = 20;
  const landscape = pageWmm > pageHmm;
  const r3 = (v: number): number => Math.round(v * 1000) / 1000;
  let itemId = 1000;
  const pageXml: string[] = [];
  const objXml: string[] = [];
  pages.forEach((pg, i) => {
    const px = X0;
    const py = Y0 + i * (H + GAP);
    const name = pg.kind === "front" ? "Forside" : pg.kind === "back" ? "Bakside" : `Side ${pg.number}`;
    pageXml.push(
      `  <PAGE PAGEXPOS="${px}" PAGEYPOS="${py}" PAGEWIDTH="${W}" PAGEHEIGHT="${H}" BORDERLEFT="28.35" BORDERRIGHT="28.35" BORDERTOP="28.35" BORDERBOTTOM="28.35" NUM="${i}" NAM="${xmlAttr(name)}" MNAM="Normal" Size="Custom" Orientation="${landscape ? 1 : 0}" LEFT="0" PRESET="0" VerticalGuides="" HorizontalGuides=""/>`,
    );
    const frame = (id: number, x: number, y: number, w: number, h: number): void => {
      const file = imagePath(id);
      if (!file) return;
      itemId += 1;
      objXml.push(
        `  <PAGEOBJECT XPOS="${r3(px + x)}" YPOS="${r3(py + y)}" OwnPage="${i}" ItemID="${itemId}" PTYPE="2" WIDTH="${r3(w)}" HEIGHT="${r3(h)}" FRTYPE="0" CLIPEDIT="0" PWIDTH="0" PCOLOR="None" PCOLOR2="None" PLINEART="1" ANNAME="${xmlAttr(file)}" LAYER="0" PFILE="${xmlAttr(file)}" SCALETYPE="1" RATIO="1" LOCALSCX="1" LOCALSCY="1" LOCALX="0" LOCALY="0" PICART="1" ROT="0"/>`,
      );
    };
    if (pg.spanPhoto !== undefined) {
      frame(pg.spanPhoto, pg.spanSide === "left" ? 0 : -W, 0, 2 * W, H);
    } else if (pg.wrapPhoto !== undefined) {
      frame(pg.wrapPhoto, pg.kind === "back" ? 0 : -W, 0, 2 * W, H);
    } else {
      const rects = rectsFor(pg);
      pg.photos.forEach((id, k) => {
        const r = rects[k];
        if (r) frame(id, r.x * W, r.y * H, r.w * W, r.h * H);
      });
    }
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<SCRIBUSUTF8NEW Version="1.5.8">
 <DOCUMENT ANZPAGES="${pages.length}" PAGEWIDTH="${W}" PAGEHEIGHT="${H}" BORDERLEFT="28.35" BORDERRIGHT="28.35" BORDERTOP="28.35" BORDERBOTTOM="28.35" ORIENTATION="${landscape ? 1 : 0}" PAGESIZE="Custom" FIRSTNUM="1" BOOK="0" AUTOSPALTEN="1" ABSTSPALTEN="11" UNITS="1" DFONT="DejaVu Sans Book" DSIZE="12" DCOL="1" DGAP="0" TITLE="${xmlAttr(title)}" AUTHOR="" COMMENTS="Laget i Skimre (skimre.photo)" KEYWORDS="" PUBLISHER="" DOCDATE="" DOCTYPE="" DOCFORMAT="" DOCIDENT="" DOCSOURCE="" DOCLANGINFO="" DOCRELATION="" DOCCOVER="" DOCRIGHTS="" DOCCONTRIB="" ScratchBottom="20" ScratchLeft="100" ScratchRight="100" ScratchTop="20" GapHorizontal="0" GapVertical="${GAP}" ALAYER="0" currentProfile="Default">
  <COLOR NAME="Black" SPACE="CMYK" C="0" M="0" Y="0" K="100"/>
  <COLOR NAME="White" SPACE="CMYK" C="0" M="0" Y="0" K="0"/>
  <LAYERS NUMMER="0" LEVEL="0" NAME="Bilder" SICHTBAR="1" DRUCKEN="1" EDIT="1" SELECT="0" FLOW="1" TRANS="1" BLEND="0" OUTL="0" LAYERC="#000000"/>
  <PageSets>
   <Set Name="Single Page" FirstPage="0" Rows="1" Columns="1" GapHorizontal="0" GapVertical="${GAP}" GapBelow="${GAP}"/>
  </PageSets>
  <MASTERPAGE PAGEXPOS="${X0}" PAGEYPOS="${Y0}" PAGEWIDTH="${W}" PAGEHEIGHT="${H}" BORDERLEFT="28.35" BORDERRIGHT="28.35" BORDERTOP="28.35" BORDERBOTTOM="28.35" NUM="0" NAM="Normal" MNAM="" Size="Custom" Orientation="${landscape ? 1 : 0}" LEFT="0" PRESET="0" VerticalGuides="" HorizontalGuides=""/>
${pageXml.join("\n")}
${objXml.join("\n")}
 </DOCUMENT>
</SCRIBUSUTF8NEW>
`;
}

// ---------------------------------------------------------------------------
// Brukergrensesnitt
// ---------------------------------------------------------------------------

export interface PlannerTemplate {
  id: string;
  label: string;
  slots: Rect[];
  /** Har tekstfelt (tittel/brødtekst). */
  text: Rect | null;
}

export interface BookPlannerHost {
  pool(): FileEntry[];
  papers(): Array<{ id: string; label: string; wMm: number; hMm: number }>;
  landscape(): boolean;
  templates(): PlannerTemplate[];
  initialPlan(): BookPlan;
  initialSettings(): BookSettings;
  /** Lagre planen i layoutprosjektet (uten å endre sidene). */
  save(plan: BookPlan): void;
  /** Bygg layout-sider fra planen. */
  apply(plan: BookPlan, settings: BookSettings): void;
  status(text: string, isError?: boolean): void;
  parent: HTMLElement;
}

const en = (): boolean => getLocale() === "en";
const tr = (nb: string, enTxt: string): string => (en() ? enTxt : nb);

export function openBookPlanner(host: BookPlannerHost): void {
  const pool = host.pool();
  const byId = new Map(pool.map((f) => [f.id, f]));
  const templates = host.templates();
  const tplById = new Map(templates.map((t) => [t.id, t]));
  const capacity: CapacityFn = (tpl) => {
    if (!tpl || tpl === "auto") return MAX_PER_PAGE;
    return tplById.get(tpl)?.slots.length ?? MAX_PER_PAGE;
  };
  let plan = sanitizePlan(host.initialPlan()) ?? emptyPlan();
  const settings: BookSettings = sanitizeSettings(plan.settings ?? host.initialSettings(), host.initialSettings().paperId);
  plan.settings = settings;
  for (const id of placedIds(plan)) if (!byId.has(id)) removeFromPlan(plan, id);
  const history: BookPlan[] = [];
  const pushHistory = (): void => { history.push(clonePlan(plan)); if (history.length > 80) history.shift(); };
  let selectedPhoto: number | null = null;
  let selectedPage: PageRef | null = { zone: "front" };
  /** -1 = omslag, 0.. = innmatsoppslag. */
  let current = -1;
  let tableLimit = 240;

  const pageSize = (): { w: number; h: number } => {
    const p = host.papers().find((x) => x.id === settings.paperId) ?? host.papers()[0]!;
    return host.landscape() ? { w: p.hMm, h: p.wMm } : { w: p.wMm, h: p.hMm };
  };

  const dlg = document.createElement("dialog");
  dlg.className = "kr-book-dialog";
  const root = document.createElement("div");
  root.className = "kr-book-root";
  dlg.append(root);

  const mkBtn = (label: string, fn: () => void, cls = "small", tip = ""): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    if (tip) b.title = tip;
    b.addEventListener("click", fn);
    return b;
  };

  // --- Topplinje
  const head = document.createElement("header");
  head.className = "kr-book-head";
  const titleWrap = document.createElement("div");
  const h2 = document.createElement("h2");
  h2.textContent = tr("Lysbord – planlegg boken", "Light table – plan your book");
  const hint = document.createElement("p");
  hint.textContent = tr(
    "Dra bilder fra lysbordet inn i boken. Slipp på ryggen for et bilde over to sider. Bilder som blir liggende på lysbordet kommer ikke med.",
    "Drag photos from the light table into the book. Drop on the spine for a photo across two pages. Photos left on the table are not included.",
  );
  titleWrap.append(h2, hint);
  const headBtns = document.createElement("div");
  headBtns.className = "kr-book-head-btns";
  const undoBtn = mkBtn(tr("↶ Angre", "↶ Undo"), () => {
    const prev = history.pop();
    if (prev) { plan = prev; plan.settings = settings; render(); }
  }, "small", "Ctrl+Z");
  const autoBtn = mkBtn(tr("Fordel automatisk", "Auto-fill"), () => {
    const loose = pool.map((f) => f.id).filter((id) => !placedIds(plan).has(id));
    if (!loose.length) return;
    pushHistory();
    const n = autoDistribute(plan, loose, 1, capacity);
    host.status(tr(`La ${n} bilde(r) inn i boken.`, `Placed ${n} photo(s) in the book.`));
    render();
  }, "small", tr("Legger bildene fra lysbordet inn på tomme sider i rekkefølge (ett per side).", "Puts table photos onto empty pages in order (one per page)."));
  const exportBtn = mkBtn(tr("Eksporter ▾", "Export ▾"), () => openExportMenu());
  const closeBtn = mkBtn(tr("Lukk", "Close"), () => { host.save(plan); dlg.close(); });
  const applyBtn = mkBtn(tr("Bruk i layout", "Use in layout"), () => {
    host.save(plan);
    host.apply(plan, settings);
    dlg.close();
  }, "primary", tr("Bygger layoutsidene i denne rekkefølgen med valgte innstillinger (kan angres i layouten).", "Builds the layout pages in this order with the chosen settings (undo available in the layout)."));
  headBtns.append(undoBtn, autoBtn, exportBtn, closeBtn, applyBtn);
  head.append(titleWrap, headBtns);

  // --- Tre kolonner: maler/innstillinger · bok + navigasjon · lysbord
  const main = document.createElement("div");
  main.className = "kr-book-main";
  const side = document.createElement("aside");
  side.className = "kr-book-side";
  const stage = document.createElement("section");
  stage.className = "kr-book-stage";
  const spreadHost = document.createElement("div");
  spreadHost.className = "kr-book-spread-host";
  const spreadBar = document.createElement("div");
  spreadBar.className = "kr-book-spread-bar";
  const nav = document.createElement("div");
  nav.className = "kr-book-nav";
  stage.append(spreadBar, spreadHost, nav);
  const tablePane = document.createElement("section");
  tablePane.className = "kr-book-table";
  tablePane.dataset.drop = "table";
  const tableHead = document.createElement("div");
  tableHead.className = "kr-book-table-head";
  const tableGrid = document.createElement("div");
  tableGrid.className = "kr-book-table-grid";
  tablePane.append(tableHead, tableGrid);
  main.append(side, stage, tablePane);
  const summary = document.createElement("div");
  summary.className = "kr-book-summary";
  root.append(head, main, summary);

  // --- Venstre: sidemaler (skjematisk) + innstillinger
  const sec = (title: string): { box: HTMLElement; body: HTMLElement } => {
    const box = document.createElement("section");
    box.className = "kr-book-sec";
    const h = document.createElement("h3");
    h.textContent = title;
    const body = document.createElement("div");
    body.className = "kr-book-sec-body";
    box.append(h, body);
    side.append(box);
    return { box, body };
  };
  const tplSec = sec(tr("Sidemaler", "Page templates"));
  const tplHint = document.createElement("p");
  tplHint.className = "kr-book-hint";
  const tplGrid = document.createElement("div");
  tplGrid.className = "kr-book-tpl-grid";
  tplSec.body.append(tplHint, tplGrid);

  const schematic = (slots: Rect[], text: Rect | null, isAuto = false): HTMLElement => {
    const mini = document.createElement("div");
    mini.className = "kr-book-tpl-mini";
    const sz = pageSize();
    mini.style.aspectRatio = `${sz.w / Math.max(1, sz.h)}`;
    if (isAuto) {
      const a = document.createElement("span");
      a.className = "kr-book-tpl-auto";
      a.textContent = "1–4";
      mini.append(a);
    }
    for (const s of slots) {
      const r = document.createElement("i");
      r.style.cssText = `left:${s.x * 100}%;top:${s.y * 100}%;width:${s.w * 100}%;height:${s.h * 100}%;`;
      mini.append(r);
    }
    if (text) {
      const tx = document.createElement("b");
      tx.style.cssText = `left:${text.x * 100}%;top:${text.y * 100}%;width:${text.w * 100}%;`;
      mini.append(tx);
    }
    return mini;
  };

  const renderTemplates = (): void => {
    const cur = selectedPage ? pageTemplate(plan, selectedPage) ?? "auto" : null;
    tplHint.textContent = selectedPage
      ? tr(`Klikk en mal for ${pageName(selectedPage)}.`, `Click a template for ${pageName(selectedPage)}.`)
      : tr("Velg en side i boken først.", "Select a page in the book first.");
    const items: Array<{ id: string; label: string; node: HTMLElement }> = [
      { id: "auto", label: tr("Automatisk", "Automatic"), node: schematic(frameRects(1, false, 0.1), null, true) },
      ...templates.map((tp) => ({ id: tp.id, label: tp.label, node: schematic(tp.slots, tp.text) })),
    ];
    tplGrid.replaceChildren(...items.map((it) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `kr-book-tpl${cur === it.id ? " is-active" : ""}`;
      b.title = it.label;
      b.disabled = !selectedPage;
      const cap = document.createElement("span");
      cap.textContent = it.label;
      b.append(it.node, cap);
      b.addEventListener("click", () => {
        if (!selectedPage) return;
        pushHistory();
        const moved = setPageTemplate(plan, selectedPage, it.id, capacity);
        if (moved) host.status(tr(`${moved} bilde(r) fikk ikke plass og ble lagt på lysbordet.`, `${moved} photo(s) did not fit and were moved to the table.`));
        render();
      });
      return b;
    }));
  };

  // Innstillinger for bok og trykk
  const setSec = sec(tr("Bok og trykk", "Book & print"));
  const field = (label: string, ctrl: HTMLElement, tip = ""): HTMLElement => {
    const f = document.createElement("label");
    f.className = "kr-book-field";
    if (tip) f.title = tip;
    const s = document.createElement("span");
    s.textContent = label;
    f.append(s, ctrl);
    return f;
  };
  const select = (opts: Array<[string, string]>, value: string, onChange: (v: string) => void): HTMLSelectElement => {
    const s = document.createElement("select");
    for (const [v, l] of opts) s.append(new Option(l, v));
    s.value = value;
    s.addEventListener("change", () => { onChange(s.value); render(); });
    return s;
  };
  const formatSel = select(host.papers().map((p) => [p.id, p.label]), settings.paperId, (v) => { settings.paperId = v; });
  const paperSel = select([
    ["matte150", tr("Matt 150 g", "Matte 150 gsm")],
    ["silk170", tr("Silk 170 g", "Silk 170 gsm")],
    ["gloss200", tr("Glanset 200 g", "Gloss 200 gsm")],
    ["fineart250", tr("Fine art 250 g", "Fine art 250 gsm")],
  ], settings.paper, (v) => { settings.paper = v as PaperKind; });
  const coverSeg = document.createElement("div");
  coverSeg.className = "kr-book-seg";
  const coverBtns: Array<[CoverKind, HTMLButtonElement]> = (["soft", "hard"] as CoverKind[]).map((k) => {
    const b = mkBtn(k === "soft" ? tr("Myk perm", "Softcover") : tr("Hardcover", "Hardcover"), () => { settings.cover = k; render(); });
    coverSeg.append(b);
    return [k, b];
  });
  const spineIn = document.createElement("input");
  spineIn.type = "number";
  spineIn.min = "1"; spineIn.max = "120"; spineIn.step = "0.5";
  spineIn.addEventListener("change", () => {
    const v = Number(spineIn.value);
    settings.spineMm = Number.isFinite(v) && v > 0 ? Math.min(120, v) : null;
    render();
  });
  const spineAuto = mkBtn(tr("Auto", "Auto"), () => { settings.spineMm = null; render(); });
  const spineRow = document.createElement("div");
  spineRow.className = "kr-book-row";
  const spineOut = document.createElement("span");
  spineOut.className = "kr-book-hint";
  spineRow.append(spineIn, document.createTextNode("mm"), spineAuto);
  const pnCb = document.createElement("input");
  pnCb.type = "checkbox";
  pnCb.addEventListener("change", () => { settings.pageNumbers = pnCb.checked; render(); });
  const pnPos = select([
    ["outer_bottom", tr("Nede, ytterkant", "Bottom, outer edge")],
    ["center_bottom", tr("Nede, midtstilt", "Bottom, centred")],
    ["outer_top", tr("Oppe, ytterkant", "Top, outer edge")],
  ], settings.pageNumberPos, (v) => { settings.pageNumberPos = v as PageNumPos; });
  const pnRow = document.createElement("div");
  pnRow.className = "kr-book-row";
  pnRow.append(pnCb, pnPos);
  const sharpSel = select([
    ["off", tr("Av", "Off")],
    ["low", tr("Lav (glanset papir)", "Low (gloss paper)")],
    ["standard", tr("Standard", "Standard")],
    ["high", tr("Høy (matt/fine art)", "High (matte/fine art)")],
  ], settings.sharpening, (v) => { settings.sharpening = v as SharpenLevel; });
  const bleedCb = document.createElement("input");
  bleedCb.type = "checkbox";
  bleedCb.addEventListener("change", () => { settings.fullBleed = bleedCb.checked; render(); });
  setSec.body.append(
    field(tr("Format", "Format"), formatSel),
    field(tr("Papir", "Paper"), paperSel, tr("Brukes til å beregne ryggbredden.", "Used to calculate the spine width.")),
    field(tr("Omslag", "Cover"), coverSeg),
    field(tr("Ryggbredde", "Spine width"), spineRow, tr("Beregnes automatisk fra sideantall, papir og omslag. Skriv inn verdien fra trykkeriet for å overstyre.", "Calculated from page count, paper and cover. Enter your printer’s value to override.")),
    spineOut,
    field(tr("Sidenummer", "Page numbers"), pnRow),
    field(tr("Utskriftsskarphet", "Output sharpening"), sharpSel, tr("Skarphet som legges på bildene ved PDF-eksport og utskrift. Matt papir trenger mer enn glanset.", "Sharpening applied to photos for PDF export and printing. Matte paper needs more than gloss.")),
    field(tr("Utfallende enkeltbilder", "Full-bleed single photos"), bleedCb, tr("Sider med ett bilde (malen «Automatisk») fylles helt ut til kanten.", "Pages with one photo (“Automatic” template) fill to the edge.")),
  );

  // --- Hjelpere
  function pageName(ref: PageRef): string {
    if (ref.zone === "front") return tr("forsiden", "the front cover");
    if (ref.zone === "back") return tr("baksiden", "the back cover");
    const n = 2 * ref.spread + (ref.zone === "left" ? 1 : 2);
    return tr(`side ${n}`, `page ${n}`);
  }
  const sameRef = (a: PageRef | null, b: PageRef): boolean =>
    !!a && a.zone === b.zone && (a.zone === "front" || a.zone === "back" || (a as { spread: number }).spread === (b as { spread: number }).spread);

  const photoEl = (id: number, opts: { removable?: boolean; fill?: boolean } = {}): HTMLElement => {
    const f = byId.get(id);
    const el = document.createElement("div");
    el.className = `kr-book-photo${selectedPhoto === id ? " is-selected" : ""}${opts.fill ? " is-fill" : ""}`;
    el.dataset.photo = String(id);
    const img = document.createElement("img");
    img.draggable = false;
    img.loading = "lazy";
    img.alt = f?.fileName ?? "";
    if (f) img.src = thumbUrl(f);
    el.title = f ? `${f.folder ? `${f.folder}/` : ""}${f.fileName}` : "";
    el.append(img);
    if (opts.removable) {
      const x = document.createElement("button");
      x.type = "button";
      x.className = "kr-book-photo-x";
      x.textContent = "×";
      x.title = tr("Legg tilbake på lysbordet", "Put back on the table");
      x.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      x.addEventListener("click", (ev) => {
        ev.stopPropagation();
        pushHistory();
        removeFromPlan(plan, id);
        render();
      });
      el.append(x);
    }
    return el;
  };

  function setDrop(el: HTMLElement, z: DropZone): void {
    el.dataset.drop = JSON.stringify(z);
  }

  /** Én side tegnet med sidemalens rammer (WYSIWYG) eller automatisk rutenett. */
  const pageEl = (ref: PageRef, photos: number[], label: string, extraCls: string, numberSide: "left" | "right" | null): HTMLElement => {
    const sz = pageSize();
    const page = document.createElement("div");
    page.className = `kr-book-page ${extraCls}${sameRef(selectedPage, ref) ? " is-page-selected" : ""}`;
    page.style.aspectRatio = `${sz.w / Math.max(1, sz.h)}`;
    page.dataset.page = JSON.stringify(ref);
    setDrop(page, ref as DropZone);
    const tplId = pageTemplate(plan, ref) ?? "auto";
    const tp = tplId === "auto" ? null : tplById.get(tplId) ?? null;
    const rects: Rect[] = tp
      ? tp.slots
      : settings.fullBleed && photos.length === 1
        ? [{ x: 0, y: 0, w: 1, h: 1 }]
        : frameRects(photos.length, sz.w > sz.h, 0.07, 0.035);
    if (tp?.text) {
      const tx = document.createElement("div");
      tx.className = "kr-book-text-ph";
      tx.style.cssText = `left:${tp.text.x * 100}%;top:${tp.text.y * 100}%;width:${tp.text.w * 100}%;`;
      page.append(tx);
    }
    rects.forEach((r, k) => {
      const id = photos[k];
      if (id !== undefined) {
        const ph = photoEl(id, { removable: true, fill: true });
        ph.style.cssText = `position:absolute;left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;`;
        setDrop(ph, { ...(ref as DropZone), index: k } as DropZone);
        page.append(ph);
      } else if (tp) {
        const slot = document.createElement("div");
        slot.className = "kr-book-slot-empty";
        slot.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;`;
        page.append(slot);
      }
    });
    if (!photos.length && !tp) {
      const empty = document.createElement("span");
      empty.className = "kr-book-page-empty";
      empty.textContent = tr("Slipp bilder her", "Drop photos here");
      page.append(empty);
    }
    if (settings.pageNumbers && numberSide) {
      const n = document.createElement("span");
      n.className = `kr-book-pnum pos-${settings.pageNumberPos} side-${numberSide}`;
      n.textContent = label.replace(/\D+/g, "");
      page.append(n);
    }
    const lbl = document.createElement("span");
    lbl.className = "kr-book-page-label";
    lbl.textContent = `${label}${tplId !== "auto" && tp ? ` · ${tp.label}` : ""}`;
    page.append(lbl);
    return page;
  };

  const spineEl = (drop: DropZone, widthPx: number, tip: string, label: string): HTMLElement => {
    const sp = document.createElement("div");
    sp.className = "kr-book-spine";
    sp.style.flex = `0 0 ${widthPx}px`;
    sp.style.width = `${widthPx}px`;
    setDrop(sp, drop);
    sp.title = tip;
    const t = document.createElement("span");
    t.textContent = label;
    sp.append(t);
    return sp;
  };

  const spanEl = (id: number, drop: DropZone, label: string, ratio: number): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "kr-book-span";
    wrap.style.aspectRatio = `${ratio}`;
    setDrop(wrap, drop);
    const p = photoEl(id, { removable: true, fill: true });
    p.style.cssText = "position:absolute;inset:0;";
    setDrop(p, drop);
    const lbl = document.createElement("span");
    lbl.className = "kr-book-page-label";
    lbl.textContent = label;
    const spineMark = document.createElement("div");
    spineMark.className = "kr-book-span-spine";
    wrap.append(p, spineMark, lbl);
    return wrap;
  };

  const spineMm = (): number => settings.spineMm ?? computeSpineMm(plan.spreads.length * 2, settings.paper, settings.cover);

  /** Skalerer oppslaget så hele boken alltid er synlig (uten rulling). */
  function fitBook(): void {
    const book = spreadHost.firstElementChild as HTMLElement | null;
    if (!book) return;
    const sz = pageSize();
    const ratio = (2 * sz.w) / Math.max(1, sz.h);
    const availW = Math.max(200, spreadHost.clientWidth - 56);
    const availH = Math.max(160, spreadHost.clientHeight - 60);
    book.style.width = `${Math.floor(Math.min(availW, availH * ratio, 1100))}px`;
  }
  const onResize = (): void => fitBook();
  window.addEventListener("resize", onResize);
  dlg.addEventListener("close", () => window.removeEventListener("resize", onResize));

  // --- Render
  function render(): void {
    current = Math.max(-1, Math.min(plan.spreads.length - 1, current));
    const sz = pageSize();
    const placed = placedIds(plan);
    const loose = pool.filter((f) => !placed.has(f.id));

    // Lysbord
    tableHead.replaceChildren();
    const th = document.createElement("strong");
    th.textContent = tr("Lysbord", "Light table");
    const tc = document.createElement("span");
    tc.textContent = tr(`${loose.length} utenfor boken – blir ikke med`, `${loose.length} outside the book – not included`);
    tableHead.append(th, tc);
    tableGrid.replaceChildren(...loose.slice(0, tableLimit).map((f) => photoEl(f.id)));
    if (loose.length > tableLimit) {
      const more = mkBtn(tr(`Vis flere (${loose.length - tableLimit})`, `Show more (${loose.length - tableLimit})`), () => { tableLimit += 240; render(); });
      more.classList.add("kr-book-more");
      tableGrid.append(more);
    }

    // Innstillinger
    formatSel.value = settings.paperId;
    paperSel.value = settings.paper;
    for (const [k, b] of coverBtns) b.classList.toggle("is-active", settings.cover === k);
    spineIn.value = settings.spineMm !== null ? String(settings.spineMm) : "";
    spineIn.placeholder = String(computeSpineMm(plan.spreads.length * 2, settings.paper, settings.cover));
    spineOut.textContent = settings.spineMm !== null
      ? tr(`Manuell: ${settings.spineMm} mm`, `Manual: ${settings.spineMm} mm`)
      : tr(`Beregnet: ${spineMm()} mm for ${plan.spreads.length * 2} innmatsider`, `Calculated: ${spineMm()} mm for ${plan.spreads.length * 2} inner pages`);
    pnCb.checked = settings.pageNumbers;
    pnPos.disabled = !settings.pageNumbers;
    pnPos.value = settings.pageNumberPos;
    sharpSel.value = settings.sharpening;
    bleedCb.checked = settings.fullBleed;
    renderTemplates();

    // Aktivt oppslag (stort)
    spreadBar.replaceChildren();
    const book = document.createElement("div");
    book.className = `kr-book-book${settings.cover === "hard" && current === -1 ? " is-hard" : ""}`;
    const pageRatio = sz.w / Math.max(1, sz.h);
    if (current === -1) {
      const title = document.createElement("strong");
      title.textContent = settings.cover === "hard" ? tr("Omslag · hardcover", "Cover · hardcover") : tr("Omslag · myk perm", "Cover · softcover");
      spreadBar.append(title);
      // Ryggen tegnes i riktig forhold til sidebredden.
      const approxPagePx = Math.min(420, (stage.clientWidth || 900) * 0.42);
      const spinePx = Math.max(14, Math.round((spineMm() / Math.max(1, sz.w)) * approxPagePx));
      if (plan.wrap !== null) {
        book.append(spanEl(plan.wrap, { zone: "wrap" }, tr("Bakside · rygg · forside", "Back · spine · front"), pageRatio * 2));
      } else {
        book.append(
          pageEl({ zone: "back" }, plan.back, tr("Bakside", "Back cover"), "is-left is-cover-page", null),
          spineEl({ zone: "wrap" }, spinePx, tr("Slipp her for ett bilde rundt hele omslaget", "Drop here for one photo around the whole cover"), `${tr("RYGG", "SPINE")} ${spineMm()} mm`),
          pageEl({ zone: "front" }, plan.front, tr("Forside", "Front cover"), "is-right is-cover-page", null),
        );
      }
    } else {
      const s = plan.spreads[current]!;
      const l = 2 * current + 1;
      const title = document.createElement("strong");
      title.textContent = tr(`Oppslag ${current + 1} · side ${l}–${l + 1}`, `Spread ${current + 1} · pages ${l}–${l + 1}`);
      const tools = document.createElement("span");
      tools.className = "kr-book-spread-tools";
      const mv = (dir: number): void => {
        const j = current + dir;
        if (j < 0 || j >= plan.spreads.length) return;
        pushHistory();
        [plan.spreads[j], plan.spreads[current]] = [plan.spreads[current]!, plan.spreads[j]!];
        current = j;
        render();
      };
      const up = mkBtn(tr("◀ Flytt fram", "◀ Move earlier"), () => mv(-1));
      up.disabled = current === 0;
      const down = mkBtn(tr("Flytt bak ▶", "Move later ▶"), () => mv(1));
      down.disabled = current === plan.spreads.length - 1;
      const del = mkBtn(tr("Fjern oppslag", "Remove spread"), () => {
        pushHistory();
        plan.spreads.splice(current, 1);
        if (!plan.spreads.length) plan.spreads.push({ left: [], right: [], span: null });
        current = Math.min(current, plan.spreads.length - 1);
        render();
      });
      tools.append(up, down, del);
      spreadBar.append(title, tools);
      if (s.span !== null) {
        book.append(spanEl(s.span, { zone: "span", spread: current }, tr(`Side ${l}–${l + 1} (over ryggen)`, `Pages ${l}–${l + 1} (across spine)`), pageRatio * 2));
      } else {
        book.append(
          pageEl({ zone: "left", spread: current }, s.left, tr(`Side ${l}`, `Page ${l}`), "is-left", "left"),
          spineEl({ zone: "span", spread: current }, 22, tr("Slipp her for å legge bildet over begge sidene", "Drop here to run the photo across both pages"), tr("RYGG", "SPINE")),
          pageEl({ zone: "right", spread: current }, s.right, tr(`Side ${l + 1}`, `Page ${l + 1}`), "is-right", "right"),
        );
      }
    }
    spreadHost.replaceChildren(book);
    fitBook();

    // Navigasjon under boken: miniatyrer av alle oppslag
    nav.replaceChildren();
    const prev = mkBtn("◀", () => { current = Math.max(-1, current - 1); render(); }, "small", tr("Forrige (←)", "Previous (←)"));
    prev.disabled = current === -1;
    const next = mkBtn("▶", () => { current = Math.min(plan.spreads.length - 1, current + 1); render(); }, "small", tr("Neste (→)", "Next (→)"));
    next.disabled = current === plan.spreads.length - 1;
    const strip = document.createElement("div");
    strip.className = "kr-book-strip";
    const miniPage = (photos: number[], spanOrWrap: number | null): HTMLElement => {
      const mp = document.createElement("div");
      mp.className = "kr-book-mini-page";
      mp.style.aspectRatio = `${pageRatio}`;
      const first = spanOrWrap ?? photos[0];
      if (first !== undefined) {
        const f = byId.get(first);
        const img = document.createElement("img");
        img.loading = "lazy";
        img.draggable = false;
        if (f) img.src = thumbUrl(f);
        mp.append(img);
        if (photos.length > 1) {
          const badge = document.createElement("span");
          badge.textContent = `+${photos.length - 1}`;
          mp.append(badge);
        }
      }
      return mp;
    };
    const miniSpread = (idx: number): HTMLElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `kr-book-mini${idx === current ? " is-active" : ""}`;
      const pages = document.createElement("div");
      pages.className = "kr-book-mini-pages";
      if (idx === -1) {
        pages.append(miniPage(plan.back, plan.wrap), miniPage(plan.front, plan.wrap));
        setDrop(b, plan.wrap !== null ? { zone: "wrap" } : { zone: "front" });
      } else {
        const s = plan.spreads[idx]!;
        pages.append(miniPage(s.left, s.span), miniPage(s.right, s.span));
        setDrop(b, { zone: "spread", spread: idx });
      }
      const cap = document.createElement("span");
      cap.textContent = idx === -1 ? tr("Omslag", "Cover") : `${2 * idx + 1}–${2 * idx + 2}`;
      b.append(pages, cap);
      b.addEventListener("click", () => { current = idx; selectedPage = idx === -1 ? { zone: "front" } : { zone: "left", spread: idx }; render(); });
      return b;
    };
    strip.append(miniSpread(-1), ...plan.spreads.map((_, i) => miniSpread(i)));
    const addSpread = mkBtn(tr("+ Oppslag", "+ Spread"), () => {
      pushHistory();
      plan.spreads.splice(current + 1, 0, { left: [], right: [], span: null });
      current += 1;
      selectedPage = { zone: "left", spread: current };
      render();
    }, "small", tr("Setter inn et tomt oppslag etter det aktive", "Inserts an empty spread after the current one"));
    const trim = mkBtn(tr("Fjern tomme", "Remove empty"), () => {
      pushHistory();
      plan.spreads = plan.spreads.filter((s) => s.span !== null || s.left.length || s.right.length);
      if (!plan.spreads.length) plan.spreads.push({ left: [], right: [], span: null });
      render();
    });
    nav.append(prev, strip, next, addSpread, trim);
    window.requestAnimationFrame(() => strip.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "center" }));

    const inner = plan.spreads.length * 2;
    summary.textContent = tr(
      `${placed.size} bilde(r) i boken · ${inner} innmatsider + omslag · rygg ${spineMm()} mm · ${loose.length} på lysbordet${selectedPhoto !== null ? " · Valgt bilde: klikk på en side for å legge det der (Esc avbryter)" : ""}`,
      `${placed.size} photo(s) in the book · ${inner} inner pages + cover · spine ${spineMm()} mm · ${loose.length} on the table${selectedPhoto !== null ? " · Selected photo: click a page to place it (Esc cancels)" : ""}`,
    );
    undoBtn.disabled = history.length === 0;
  }

  // --- Dra og slipp (pekerbasert, fungerer med mus, pen og berøring)
  let drag: { id: number; startX: number; startY: number; moved: boolean; ghost: HTMLElement | null; hover: HTMLElement | null } | null = null;
  const zoneAt = (x: number, y: number): { el: HTMLElement; zone: DropZone } | null => {
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    const el = hit?.closest<HTMLElement>("[data-drop]");
    if (!el || !dlg.contains(el)) return null;
    const raw = el.dataset.drop ?? "";
    if (raw === "table") return { el, zone: { zone: "table" } };
    try { return { el, zone: JSON.parse(raw) as DropZone }; } catch { return null; }
  };
  const doPlace = (id: number, zone: DropZone): void => {
    pushHistory();
    if (!placePhoto(plan, id, zone, capacity)) {
      history.pop();
      host.status(tr("Det er ikke plass der – velg en annen side eller en mal med flere rammer.", "No room there – pick another page or a template with more frames."), true);
    } else if (zone.zone === "left" || zone.zone === "right" || zone.zone === "front" || zone.zone === "back") {
      selectedPage = zone.zone === "front" || zone.zone === "back" ? { zone: zone.zone } : { zone: zone.zone, spread: zone.spread };
    }
    selectedPhoto = null;
    render();
  };
  root.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const ph = (ev.target as HTMLElement).closest<HTMLElement>("[data-photo]");
    if (!ph) return;
    ev.preventDefault();
    drag = { id: Number(ph.dataset.photo), startX: ev.clientX, startY: ev.clientY, moved: false, ghost: null, hover: null };
    root.setPointerCapture(ev.pointerId);
  });
  root.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      const f = byId.get(drag.id);
      const g = document.createElement("div");
      g.className = "kr-book-ghost";
      const img = document.createElement("img");
      if (f) img.src = thumbUrl(f);
      g.append(img);
      dlg.append(g);
      drag.ghost = g;
      root.classList.add("is-dragging");
    }
    if (drag.ghost) {
      drag.ghost.style.left = `${ev.clientX}px`;
      drag.ghost.style.top = `${ev.clientY}px`;
    }
    const hit = zoneAt(ev.clientX, ev.clientY);
    const target = hit?.el.closest<HTMLElement>(".kr-book-page, .kr-book-spine, .kr-book-span, .kr-book-table, .kr-book-mini") ?? null;
    if (drag.hover !== target) {
      drag.hover?.classList.remove("is-hover");
      target?.classList.add("is-hover");
      drag.hover = target;
    }
  });
  const stopDragVisuals = (d: NonNullable<typeof drag>): void => {
    d.ghost?.remove();
    d.hover?.classList.remove("is-hover");
    root.classList.remove("is-dragging");
  };
  root.addEventListener("pointerup", (ev) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    stopDragVisuals(d);
    if (!d.moved) {
      selectedPhoto = selectedPhoto === d.id ? null : d.id;
      render();
      return;
    }
    const hit = zoneAt(ev.clientX, ev.clientY);
    if (hit) doPlace(d.id, hit.zone);
  });
  root.addEventListener("pointercancel", () => {
    if (!drag) return;
    stopDragVisuals(drag);
    drag = null;
  });
  // Klikk på en side: plasser valgt bilde, ellers velg siden (for sidemaler).
  root.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest("[data-photo]") || target.closest("button")) return;
    const pageNode = target.closest<HTMLElement>("[data-page]");
    if (selectedPhoto !== null) {
      const el = target.closest<HTMLElement>("[data-drop]");
      if (!el) return;
      const raw = el.dataset.drop ?? "";
      let zone: DropZone;
      try { zone = raw === "table" ? { zone: "table" } : (JSON.parse(raw) as DropZone); } catch { return; }
      doPlace(selectedPhoto, zone);
      return;
    }
    if (pageNode) {
      try { selectedPage = JSON.parse(pageNode.dataset.page ?? "") as PageRef; } catch { /* ignore */ }
      render();
    }
  });
  // Dobbeltklikk på et bilde på lysbordet: legg det på neste ledige side.
  tableGrid.addEventListener("dblclick", (ev) => {
    const ph = (ev.target as HTMLElement).closest<HTMLElement>("[data-photo]");
    if (!ph) return;
    pushHistory();
    autoDistribute(plan, [Number(ph.dataset.photo)], 1, capacity);
    selectedPhoto = null;
    render();
  });
  dlg.addEventListener("keydown", (ev) => {
    const inField = (ev.target as HTMLElement).closest("input, select, textarea");
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      undoBtn.click();
    } else if (inField) {
      return;
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      current = Math.max(-1, current - 1);
      render();
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      current = Math.min(plan.spreads.length - 1, current + 1);
      render();
    } else if ((ev.key === "Delete" || ev.key === "Backspace") && selectedPhoto !== null) {
      pushHistory();
      removeFromPlan(plan, selectedPhoto);
      selectedPhoto = null;
      render();
    } else if (ev.key === "Escape" && selectedPhoto !== null) {
      ev.preventDefault();
      selectedPhoto = null;
      render();
    }
  });

  // --- Eksport
  function openExportMenu(): void {
    const menu = document.createElement("div");
    menu.className = "kr-book-menu";
    const item = (label: string, desc: string, fn: () => void): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      const s = document.createElement("strong");
      s.textContent = label;
      const p = document.createElement("span");
      p.textContent = desc;
      b.append(s, p);
      b.addEventListener("click", () => { menu.remove(); fn(); });
      return b;
    };
    menu.append(
      item(tr("Scribus-dokument (.sla) + bilder", "Scribus document (.sla) + photos"),
        tr("Åpnes i Scribus (gratis, åpen kildekode). Én side per bokside med bilderammer etter sidemalene.", "Opens in Scribus (free, open source). One page per book page with image frames following the templates."),
        () => void runExport(true)),
      item(tr("Bildemappe i rekkefølge + bokplan", "Ordered photo folder + book plan"),
        tr("JPEG-er navngitt 001_forside, 002_side-01 … pluss bokplan.json/.csv – for alle layoutprogram.", "JPEGs named 001_front, 002_page-01 … plus bookplan.json/.csv – for any layout program."),
        () => void runExport(false)),
    );
    const r = exportBtn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, r.right - 360)}px`;
    menu.style.top = `${r.bottom + 4}px`;
    dlg.append(menu);
    const close = (ev: PointerEvent): void => {
      if (!menu.contains(ev.target as Node)) { menu.remove(); dlg.removeEventListener("pointerdown", close, true); }
    };
    dlg.addEventListener("pointerdown", close, true);
  }

  async function runExport(withSla: boolean): Promise<void> {
    const pages = planToPageList(plan);
    const sz = pageSize();
    const ordered: Array<{ id: number; name: string }> = [];
    const seen = new Set<number>();
    pages.forEach((pg, pi) => {
      const base = pg.kind === "front" ? tr("forside", "front") : pg.kind === "back" ? tr("bakside", "back") : `${tr("side", "page")}-${String(pg.number).padStart(2, "0")}`;
      const ids = pg.spanPhoto !== undefined ? [pg.spanPhoto] : pg.wrapPhoto !== undefined ? [pg.wrapPhoto] : pg.photos;
      ids.forEach((id, k) => {
        if (seen.has(id)) return;
        seen.add(id);
        const suffix = pg.spanPhoto !== undefined ? tr("_over-ryggen", "_across-spine") : pg.wrapPhoto !== undefined ? tr("_omslag", "_wrap") : ids.length > 1 ? `_${k + 1}` : "";
        ordered.push({ id, name: `${String(pi + 1).padStart(3, "0")}_${base}${suffix}.jpg` });
      });
    });
    if (!ordered.length) {
      host.status(tr("Boken er tom – legg inn bilder først.", "The book is empty – add photos first."), true);
      return;
    }
    const picked = await openDialog({ directory: true, multiple: false, title: tr("Velg mappe for eksporten", "Choose export folder") });
    if (typeof picked !== "string") return;
    const files = ordered.map((o) => byId.get(o.id)).filter((f): f is FileEntry => Boolean(f));
    const folder = tr("bilder", "photos");
    try {
      const imgDir = await invoke<string>("book_export_prepare", { dir: picked, sub: folder });
      const written = new Map<number, string>();
      summary.textContent = tr("Eksporterer bilder med redigeringene dine …", "Exporting photos with your edits …");
      const res = await exportFiles(
        files,
        { dir: imgDir, format: "jpeg", quality: 92, maxSize: 4000 },
        (i, text) => { summary.textContent = `${i + 1}/${files.length} · ${text}`; },
        () => false,
        (f, fileName) => { written.set(f.id, fileName); },
      );
      const renames: Array<[string, string]> = [];
      for (const o of ordered) {
        const w = written.get(o.id);
        if (w) renames.push([w, o.name]);
      }
      await invoke<number>("book_export_finalize", { dir: imgDir, renames, texts: [] });
      const finalName = new Map(ordered.filter((o) => written.has(o.id)).map((o) => [o.id, o.name]));
      const rel = (id: number): string | null => (finalName.has(id) ? `${folder}/${finalName.get(id)}` : null);
      const idsOf = (pg: PlannedPage): number[] => (pg.spanPhoto !== undefined ? [pg.spanPhoto] : pg.wrapPhoto !== undefined ? [pg.wrapPhoto] : pg.photos);
      const planDoc = {
        format: "skimre-bookplan",
        version: 1,
        pageSizeMm: sz,
        cover: settings.cover,
        paper: settings.paper,
        spineMm: spineMm(),
        pageNumbers: settings.pageNumbers ? settings.pageNumberPos : null,
        pages: pages.map((pg) => ({
          kind: pg.kind,
          number: pg.number ?? null,
          template: pg.tpl ?? "auto",
          photos: idsOf(pg).map(rel).filter(Boolean),
          acrossSpine: pg.spanPhoto !== undefined ? pg.spanSide : pg.wrapPhoto !== undefined ? "wrap" : null,
          original: idsOf(pg).map((id) => byId.get(id)?.fileName ?? ""),
        })),
      };
      const csv = ["side;type;mal;bilde;over_ryggen;original"].concat(
        planDoc.pages.flatMap((pg) => pg.photos.map((ph, k) =>
          [pg.kind === "inner" ? String(pg.number) : pg.kind, pg.kind, pg.template, ph, pg.acrossSpine ?? "", pg.original[k] ?? ""].join(";"))),
      ).join("\n");
      const texts: Array<[string, string]> = [
        ["bokplan.json", JSON.stringify(planDoc, null, 2)],
        ["bokplan.csv", csv],
      ];
      if (withSla) {
        const rectsFor = (pg: PlannedPage): Rect[] => {
          const tp = pg.tpl && pg.tpl !== "auto" ? tplById.get(pg.tpl) : undefined;
          if (tp) return tp.slots;
          if (settings.fullBleed && pg.photos.length === 1) return [{ x: 0, y: 0, w: 1, h: 1 }];
          return frameRects(pg.photos.length, sz.w > sz.h);
        };
        texts.push(["bok.sla", buildScribusSla(pages, rel, sz.w, sz.h, "Skimre bok", rectsFor)]);
      }
      await invoke<number>("book_export_finalize", { dir: picked, renames: [], texts });
      const msg = withSla
        ? tr(`Eksportert: bok.sla + ${finalName.size} bilder til ${picked}`, `Exported: bok.sla + ${finalName.size} photos to ${picked}`)
        : tr(`Eksportert: ${finalName.size} bilder i rekkefølge + bokplan til ${picked}`, `Exported: ${finalName.size} ordered photos + book plan to ${picked}`);
      host.status(msg, res.failed.length > 0);
      summary.textContent = msg + (res.failed.length ? tr(` · ${res.failed.length} feilet`, ` · ${res.failed.length} failed`) : "");
    } catch (err) {
      host.status(String(err), true);
      summary.textContent = String(err);
    }
  }

  dlg.addEventListener("close", () => dlg.remove());
  host.parent.append(dlg);
  dlg.showModal();
  render();
  window.requestAnimationFrame(fitBook);
}
