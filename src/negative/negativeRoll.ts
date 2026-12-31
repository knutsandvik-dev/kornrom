import './negativeRoll.css';
import { invoke } from '@tauri-apps/api/core'; // NEGATIVLAB8J-PREFETCH
import { t } from '../i18n';
import { NEGATIVE_ROLL_EXTENSIONS } from '../library/query';
import { isPositiveFilename } from './negativeSafety';
import type { NegativeSettings } from './negativeBatch';
import {
  captureCanvasThumbDataUrl,
  getNegativeLibraryCopyFormat,
  invalidateRollFrameSettingsCache,
  loadRollFrameSettings,
  type NegativeLibraryCopyFormat,
  renderPositiveRollThumb,
  setNegativeLibraryCopyFormat,
} from './negativeRollPreview';

const ROLL_MEDIA_RE = new RegExp(`\\.(${NEGATIVE_ROLL_EXTENSIONS.join('|')})$`, 'i');
const STRIP_POSITIVE_KEY = 'kornrom.neg.rollStripPositives.v1';

export interface RollPhoto { id: number; fileName: string; thumb: string; }

export interface NegativeRollOptions {
  /** Applies current frame settings across the rest of the roll. */
  onApplyRoll?: () => Promise<boolean | void> | boolean | void;
  /** Saves converted positive frames into the library via the background save queue. */
  onSaveRollToLibrary?: () => Promise<void> | void;
  /** Reads the live settings snapshot for the currently open frame. */
  getActiveSettings?: () => NegativeSettings | null;
  /** Reads the live positive canvas for instant active-frame strip thumbnails. */
  getActiveCanvas?: () => HTMLCanvasElement | null;
}

let roll: RollPhoto[] = [];
let rollMetaLabel: string | null = null;
let prefetchTimer = 0;
let prefetchGeneration = 0;

export function isRollCandidateFileName(fileName: string): boolean {
  return ROLL_MEDIA_RE.test(fileName) && !isPositiveFilename(fileName);
}

export function setNegativeRoll(files: RollPhoto[], metaLabel?: string | null): void {
  roll = files.filter((f) => isRollCandidateFileName(f.fileName));
  rollMetaLabel = metaLabel ? metaLabel.trim() : null;
}

export function getNegativeRoll(): readonly RollPhoto[] {
  return roll;
}

export function getNegativeRollMeta(): string | null {
  return rollMetaLabel;
}

function readShowPositivesPref(): boolean {
  try {
    return localStorage.getItem(STRIP_POSITIVE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeShowPositivesPref(on: boolean): void {
  try {
    localStorage.setItem(STRIP_POSITIVE_KEY, on ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function installNegativeRoll(
  dialog: HTMLDialogElement,
  activeId?: number,
  beforeNavigate?: () => Promise<boolean>,
  opts?: NegativeRollOptions,
): void {
  if (activeId === undefined || roll.length < 2) return;
  const index = roll.findIndex((f) => f.id === activeId);
  if (index < 0) return;

  const bar = document.createElement('nav');
  bar.className = 'kr-neg-roll';
  bar.setAttribute('aria-label', t('nroll.aria'));

  const top = document.createElement('div');
  top.className = 'kr-neg-roll-top';

  const navGroup = document.createElement('div');
  navGroup.className = 'kr-neg-roll-nav';
  const prev = document.createElement('button');
  prev.type = 'button';
  prev.textContent = t('nroll.prev');
  const next = document.createElement('button');
  next.type = 'button';
  next.textContent = t('nroll.next');
  const count = document.createElement('output');
  count.textContent = t('nroll.count', { pos: index + 1, total: roll.length });
  prev.disabled = index === 0;
  next.disabled = index === roll.length - 1;
  navGroup.append(prev, count, next);

  const centerGroup = document.createElement('div');
  centerGroup.className = 'kr-neg-roll-center';
  const progressOut = document.createElement('output');
  progressOut.className = 'kr-neg-roll-progress';
  progressOut.textContent = t('nroll.progress', { done: 1, total: roll.length });

  let showPositives = readShowPositivesPref();
  const viewSwitch = document.createElement('div');
  viewSwitch.className = 'kr-neg-roll-viewswitch';
  viewSwitch.setAttribute('role', 'group');
  viewSwitch.setAttribute('aria-label', t('nroll.viewModeAria'));
  const negModeBtn = document.createElement('button');
  negModeBtn.type = 'button';
  negModeBtn.textContent = t('nroll.viewNeg');
  const posModeBtn = document.createElement('button');
  posModeBtn.type = 'button';
  posModeBtn.textContent = t('nroll.viewPos');
  const syncModeButtons = (): void => {
    negModeBtn.classList.toggle('is-active', !showPositives);
    negModeBtn.setAttribute('aria-pressed', String(!showPositives));
    posModeBtn.classList.toggle('is-active', showPositives);
    posModeBtn.setAttribute('aria-pressed', String(showPositives));
  };
  syncModeButtons();
  viewSwitch.append(negModeBtn, posModeBtn);
  centerGroup.append(progressOut, viewSwitch);

  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'kr-neg-roll-actions';
  let applyAllBtn: HTMLButtonElement | null = null;
  let saveLibBtn: HTMLButtonElement | null = null;
  if (opts?.onApplyRoll) {
    applyAllBtn = document.createElement('button');
    applyAllBtn.type = 'button';
    applyAllBtn.className = 'kr-neg-roll-action';
    applyAllBtn.textContent = t('nroll.applyAllShort', { n: roll.length - 1 });
    applyAllBtn.title = t('neg.applyRollTip');
    actionsGroup.append(applyAllBtn);
  }
  if (opts?.onSaveRollToLibrary) {
    const fmtSelect = document.createElement('select');
    fmtSelect.className = 'kr-neg-roll-fmt';
    fmtSelect.setAttribute('aria-label', t('neg.copyFmtLabel'));
    fmtSelect.title = t('neg.copyFmtTip');
    for (const [val, text] of [
      ['png', t('neg.copyFmt.png')],
      ['jpeg', t('neg.copyFmt.jpeg')],
      ['tiff16', t('neg.copyFmt.tiff16')],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      fmtSelect.append(opt);
    }
    fmtSelect.value = getNegativeLibraryCopyFormat();
    fmtSelect.addEventListener('change', () => {
      setNegativeLibraryCopyFormat(fmtSelect.value as NegativeLibraryCopyFormat);
    });
    const onFmtSync = (): void => {
      fmtSelect.value = getNegativeLibraryCopyFormat();
    };
    window.addEventListener('kornrom:negative-copy-format-changed', onFmtSync);
    dialog.addEventListener('close', () => window.removeEventListener('kornrom:negative-copy-format-changed', onFmtSync), { once: true });

    saveLibBtn = document.createElement('button');
    saveLibBtn.type = 'button';
    saveLibBtn.className = 'kr-neg-roll-action is-primary';
    saveLibBtn.textContent = t('nroll.saveLibShort');
    saveLibBtn.title = t('neg.saveRollLibraryTip');
    actionsGroup.append(fmtSelect, saveLibBtn);
  }

  top.append(navGroup, centerGroup);
  if (actionsGroup.childElementCount > 0) {
    top.append(actionsGroup);
  }

  const strip = document.createElement('div');
  strip.className = 'kr-neg-roll-strip';

  let switching = false;
  const choose = async (i: number): Promise<void> => {
    if (i < 0 || i >= roll.length || i === index || switching) return;
    switching = true;
    prev.disabled = true;
    next.disabled = true;
    count.textContent = t('nroll.saving');
    try {
      if (!beforeNavigate || !(await beforeNavigate())) {
        count.textContent = t('nroll.saveAborted');
        return;
      }
      dialog.close();
      window.dispatchEvent(new CustomEvent('kornrom:negative-roll-open', { detail: { id: roll[i].id } }));
    } catch (err) {
      count.textContent = t('nroll.saveErr', { err: String(err) });
    } finally {
      switching = false;
      prev.disabled = index === 0;
      next.disabled = index === roll.length - 1;
    }
  };
  prev.addEventListener('click', () => choose(index - 1));
  next.addEventListener('click', () => choose(index + 1));

  const onRollKey = (ev: KeyboardEvent): void => {
    if (!dialog.open || !dialog.isConnected) return;
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const target = ev.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (dialog.dataset.cropEditing === '1') return;
    if (document.querySelector('dialog:modal')) return;
    const delta = ev.key === 'ArrowRight' ? 1 : -1;
    const dest = index + delta;
    if (dest < 0 || dest >= roll.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    void choose(dest);
  };
  window.addEventListener('keydown', onRollKey);
  dialog.addEventListener('close', () => window.removeEventListener('keydown', onRollKey), { once: true });

  interface StripItemRef {
    f: RollPhoto;
    idx: number;
    btn: HTMLButtonElement;
    image: HTMLImageElement;
    badge: HTMLSpanElement;
  }
  const items: StripItemRef[] = [];
  for (let i = Math.max(0, index - 20); i < Math.min(roll.length, index + 21); i++) {
    const f = roll[i];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kr-neg-roll-item';
    b.title = f.fileName;
    b.setAttribute('aria-label', f.fileName);
    if (i === index) {
      b.classList.add('active');
      b.setAttribute('aria-current', 'true');
    }
    const image = document.createElement('img');
    image.src = f.thumb;
    image.alt = '';
    image.loading = 'lazy';
    const badge = document.createElement('span');
    badge.className = 'kr-neg-roll-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = true;
    const label = document.createElement('span');
    label.className = 'kr-neg-roll-name';
    label.textContent = f.fileName;
    b.append(image, badge, label);
    b.addEventListener('click', () => choose(i));
    strip.append(b);
    items.push({ f, idx: i, btn: b, image, badge });
    if (i === index) requestAnimationFrame(() => b.scrollIntoView({ block: 'nearest', inline: 'center' }));
  }

  bar.append(top, strip);
  dialog.append(bar);

  let refreshGen = 0;
  const refreshStrip = async (forceReload = false): Promise<void> => {
    const gen = ++refreshGen;
    if (!dialog.isConnected) return;
    if (forceReload) {
      invalidateRollFrameSettingsCache(roll.map((r) => r.id));
    }
    const activeSettings = opts?.getActiveSettings?.() ?? null;
    const settingsById = new Map<number, NegativeSettings | null>();

    // Inspect saved settings for the roll (prioritize visible strip items around active frame).
    const orderedIds = [
      ...items
        .slice()
        .sort((a, b) => Math.abs(a.idx - index) - Math.abs(b.idx - index))
        .map((it) => it.f.id),
      ...roll.map((r) => r.id),
    ];
    const seen = new Set<number>();
    const queueIds = orderedIds.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));

    const concurrency = 6;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, queueIds.length) }, async () => {
      while (cursor < queueIds.length) {
        if (!dialog.isConnected || gen !== refreshGen) return;
        const id = queueIds[cursor++]!;
        if (id === activeId && activeSettings) {
          settingsById.set(id, activeSettings);
        } else {
          const s = await loadRollFrameSettings(id, forceReload);
          settingsById.set(id, s);
        }
      }
    });
    await Promise.all(workers);
    if (!dialog.isConnected || gen !== refreshGen) return;

    let convertedCount = 0;
    for (const r of roll) {
      if (settingsById.get(r.id) || (r.id === activeId && activeSettings)) {
        convertedCount++;
      }
    }
    progressOut.textContent = t('nroll.progress', { done: convertedCount, total: roll.length });
    progressOut.classList.toggle('is-complete', convertedCount === roll.length);
    progressOut.classList.toggle('is-partial', convertedCount > 0 && convertedCount < roll.length);

    // Update strip badges and switch negative/positive previews immediately for cached/active frames.
    const pendingPositive: Array<{ item: StripItemRef; settings: NegativeSettings }> = [];
    for (const item of items) {
      const s = settingsById.get(item.f.id) ?? (item.f.id === activeId ? activeSettings : null);
      const isConv = Boolean(s);
      item.btn.classList.toggle('is-converted', isConv);
      item.btn.classList.toggle('is-unconverted', showPositives && !isConv);
      if (isConv) {
        item.badge.hidden = false;
        item.badge.className = 'kr-neg-roll-badge is-converted';
        item.badge.textContent = '✓';
        item.badge.title = t('nroll.convertedBadge');
      } else if (showPositives) {
        item.badge.hidden = false;
        item.badge.className = 'kr-neg-roll-badge is-unconverted';
        item.badge.textContent = '○';
        item.badge.title = t('nroll.unconvertedBadge');
      } else {
        item.badge.hidden = true;
      }

      if (!showPositives) {
        if (item.image.src !== item.f.thumb) item.image.src = item.f.thumb;
        continue;
      }

      if (item.f.id === activeId) {
        const liveCanvas = opts?.getActiveCanvas?.();
        const snapUrl = liveCanvas ? captureCanvasThumbDataUrl(liveCanvas) : null;
        if (snapUrl) {
          item.image.src = snapUrl;
          continue;
        }
      }
      if (s) {
        pendingPositive.push({ item, settings: s });
      } else if (item.image.src !== item.f.thumb) {
        item.image.src = item.f.thumb;
      }
    }

    if (!showPositives || pendingPositive.length === 0) return;

    // Prioritize items nearest the active frame and render up to 3 thumbnails concurrently.
    pendingPositive.sort((a, b) => Math.abs(a.item.idx - index) - Math.abs(b.item.idx - index));
    let pCursor = 0;
    const renderWorkers = Array.from({ length: Math.min(3, pendingPositive.length) }, async () => {
      while (pCursor < pendingPositive.length) {
        if (!dialog.isConnected || gen !== refreshGen || !showPositives) return;
        const job = pendingPositive[pCursor++]!;
        try {
          const posUrl = await renderPositiveRollThumb(job.item.f.id, job.item.f.thumb, job.settings);
          if (posUrl && dialog.isConnected && gen === refreshGen && showPositives) {
            job.item.image.src = posUrl;
          }
        } catch {
          // Keep original thumbnail if conversion fails on a partial/missing preview.
        }
      }
    });
    await Promise.all(renderWorkers);
  };

  negModeBtn.addEventListener('click', () => {
    if (!showPositives) return;
    showPositives = false;
    writeShowPositivesPref(false);
    syncModeButtons();
    void refreshStrip(false);
  });
  posModeBtn.addEventListener('click', () => {
    if (showPositives) return;
    showPositives = true;
    writeShowPositivesPref(true);
    syncModeButtons();
    void refreshStrip(false);
  });

  if (applyAllBtn && opts?.onApplyRoll) {
    applyAllBtn.addEventListener('click', async () => {
      if (!applyAllBtn) return;
      applyAllBtn.disabled = true;
      try {
        await opts.onApplyRoll?.();
        await refreshStrip(true);
      } finally {
        if (applyAllBtn.isConnected) applyAllBtn.disabled = false;
      }
    });
  }

  if (saveLibBtn && opts?.onSaveRollToLibrary) {
    saveLibBtn.addEventListener('click', async () => {
      if (!saveLibBtn) return;
      saveLibBtn.disabled = true;
      try {
        await opts.onSaveRollToLibrary?.();
      } finally {
        if (saveLibBtn.isConnected) saveLibBtn.disabled = false;
      }
    });
  }

  const onRefreshEvent = (ev: Event): void => {
    const reload = Boolean((ev as CustomEvent<{ reload?: boolean }> | undefined)?.detail?.reload);
    void refreshStrip(reload);
  };
  dialog.addEventListener('kornrom:negative-roll-refresh', onRefreshEvent);
  dialog.addEventListener('close', () => dialog.removeEventListener('kornrom:negative-roll-refresh', onRefreshEvent), { once: true });

  void refreshStrip(false);

  // Match Editor/Negativlab shared preview size (2048) so the Rust PreviewLoader cache key hits across modes.
  // Cancel any earlier roll prefetch when switching images quickly so LibRaw does not decode skipped frames.
  window.clearTimeout(prefetchTimer);
  const myGen = ++prefetchGeneration;
  const neighbours = [index + 1, index + 2, index - 1, index - 2]
    .filter((i) => i >= 0 && i < roll.length)
    .map((i) => roll[i].id);
  prefetchTimer = window.setTimeout(async () => {
    for (const fileId of neighbours) {
      if (!dialog.open || myGen !== prefetchGeneration) return;
      try { await invoke('prefetch_preview', { fileId, maxSize: 2048 }); } catch { /* best effort */ }
    }
  }, 800);
}
