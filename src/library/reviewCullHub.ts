// Unified Review & Cull segmented mode switcher & cross-dialog coordination hub.
import type { FileEntry } from "../api";
import { t, type I18nKey } from "../i18n";
import "./reviewCullHub.css";

export type ReviewCullMode = "review" | "compare" | "cull" | "pair";

export interface ReviewCullSwitchers {
  review?: () => void;
  compare?: () => void;
  cull?: () => void;
  pair?: () => void;
}

const MODE_ORDER: readonly ReviewCullMode[] = ["review", "compare", "cull", "pair"];

const MODE_LABELS: Record<ReviewCullMode, { label: I18nKey; tip: I18nKey }> = {
  review: { label: "hub.review", tip: "hub.reviewTip" },
  compare: { label: "hub.compare", tip: "hub.compareTip" },
  cull: { label: "hub.cull", tip: "hub.cullTip" },
  pair: { label: "hub.pair", tip: "hub.pairTip" },
};

/**
 * Create a reusable segmented mode switcher bar for Review / Compare / Smart Cull / Pair Pick.
 * Renders buttons for modes with a provided callback (and the active mode whenever at least one
 * switcher callback is present).
 */
export function createReviewCullBar(
  activeMode: ReviewCullMode,
  handlers: ReviewCullSwitchers,
): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = "kr-rc-hub";
  nav.setAttribute("aria-label", t("hub.aria"));

  const hasAny = MODE_ORDER.some((mode) => typeof handlers[mode] === "function");
  if (!hasAny) {
    nav.hidden = true;
    return nav;
  }

  for (const mode of MODE_ORDER) {
    const fn = handlers[mode];
    const isActive = mode === activeMode;
    if (typeof fn !== "function" && !isActive) continue;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `kr-rc-btn${isActive ? " is-active" : ""}`;
    btn.dataset.rcMode = mode;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.textContent = t(MODE_LABELS[mode].label);
    btn.title = t(MODE_LABELS[mode].tip);
    btn.addEventListener("click", () => {
      if (isActive) return;
      fn?.();
    });
    nav.append(btn);
  }

  return nav;
}

export interface ReviewPeerRegistration {
  open: (focusFile?: FileEntry) => void;
  files: () => FileEntry[];
  selected: () => FileEntry | null;
  updated: (file: FileEntry) => void;
  status: (msg: string, error?: boolean) => void;
  compare: (first: FileEntry, second: FileEntry) => void;
}

export interface ComparePeerRegistration {
  open: (files: readonly FileEntry[]) => void;
  updated: (file: FileEntry) => void;
  status: (msg: string, error?: boolean) => void;
}

export interface PairPeerRegistration {
  open: (focusFile?: FileEntry) => void;
  files: () => FileEntry[];
  selected: () => FileEntry | null;
  updated: (file: FileEntry) => void;
  status: (msg: string, error?: boolean) => void;
}

export interface CullHostShape {
  files: () => FileEntry[];
  updated: (file: FileEntry) => void;
  compare: (first: FileEntry, second: FileEntry) => void;
  status: (msg: string, error?: boolean) => void;
  onReviewFile?: (file: FileEntry) => void;
  switchers?: ReviewCullSwitchers;
}

type CullOpener = (host: CullHostShape) => void;

let reviewPeer: ReviewPeerRegistration | null = null;
let comparePeer: ComparePeerRegistration | null = null;
let pairPeer: PairPeerRegistration | null = null;
let cullOpener: CullOpener | null = null;

export function registerReviewPeer(peer: ReviewPeerRegistration): void {
  reviewPeer = peer;
}

export function registerComparePeer(peer: ComparePeerRegistration): void {
  comparePeer = peer;
}

export function registerPairPeer(peer: PairPeerRegistration): void {
  pairPeer = peer;
}

export function registerCullOpener(opener: CullOpener): void {
  cullOpener = opener;
}

export function resetReviewCullHub(): void {
  reviewPeer = null;
  comparePeer = null;
  pairPeer = null;
}

function getSharedCatalogHooks(): {
  files?: () => FileEntry[];
  updated?: (file: FileEntry) => void;
  status?: (msg: string, error?: boolean) => void;
  compare?: (a: FileEntry, b: FileEntry) => void;
} {
  if (reviewPeer) {
    return {
      files: reviewPeer.files,
      updated: reviewPeer.updated,
      status: reviewPeer.status,
      compare: reviewPeer.compare,
    };
  }
  if (pairPeer) {
    return {
      files: pairPeer.files,
      updated: pairPeer.updated,
      status: pairPeer.status,
      compare: comparePeer ? (a, b) => comparePeer!.open([a, b]) : undefined,
    };
  }
  return {
    updated: comparePeer?.updated,
    status: comparePeer?.status,
    compare: comparePeer ? (a, b) => comparePeer!.open([a, b]) : undefined,
  };
}

export function openHubReview(focusFile?: FileEntry): boolean {
  if (!reviewPeer) return false;
  reviewPeer.open(focusFile);
  return true;
}

export function canOpenHubReview(): boolean {
  return reviewPeer !== null;
}

export function openHubCompare(files: readonly FileEntry[]): boolean {
  if (comparePeer) {
    comparePeer.open(files);
    return true;
  }
  if (reviewPeer && files.length >= 2) {
    reviewPeer.compare(files[0]!, files[1]!);
    return true;
  }
  return false;
}

export function canOpenHubCompare(): boolean {
  return comparePeer !== null || reviewPeer !== null;
}

export function openHubPair(focusFile?: FileEntry): boolean {
  if (!pairPeer) return false;
  pairPeer.open(focusFile);
  return true;
}

export function canOpenHubPair(): boolean {
  return pairPeer !== null;
}

export function canOpenHubCull(): boolean {
  return cullOpener !== null;
}

export function openHubCull(overrides?: Partial<CullHostShape>): boolean {
  if (!cullOpener) return false;
  const shared = getSharedCatalogHooks();
  const files = overrides?.files ?? shared.files;
  const updated = overrides?.updated ?? shared.updated;
  const status = overrides?.status ?? shared.status;
  const compare = overrides?.compare ?? shared.compare;
  if (!files || !updated || !status || !compare) return false;
  cullOpener({
    files,
    updated,
    status,
    compare,
    onReviewFile: overrides?.onReviewFile ?? (reviewPeer ? (f) => reviewPeer!.open(f) : undefined),
    switchers: overrides?.switchers,
  });
  return true;
}
