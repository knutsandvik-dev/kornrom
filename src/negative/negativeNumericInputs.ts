// NEGATIVLAB8N-STABLE: persistent editable numeric inputs for Negative Lab sliders.
// Bound lazily to #kr-negative-dialog (attributes: ['open']) with active-only sync (PERF-09).
import { getLocale } from '../i18n';

type Pair = { wrapper: HTMLSpanElement; field: HTMLInputElement };
const pairs = new WeakMap<HTMLInputElement, Pair>();

const loc = (nb: string, en: string, se: string): string => {
  const l = getLocale();
  return l === 'en' ? en : l === 'se' ? se : nb;
};

function isDialogOpen(dlg: HTMLDialogElement | null): dlg is HTMLDialogElement {
  return Boolean(dlg && dlg.isConnected && (dlg.open || dlg.hasAttribute('open')));
}

function attachNumber(slider: HTMLInputElement): void {
  if (!slider.isConnected || !slider.closest('#kr-negative-dialog')) return;
  // Skjul eventuell gammel <output>-leseverdi ved siden av glidebryteren for å unngå doble tall.
  const label = slider.parentElement;
  const linkedOut = label?.querySelector<HTMLElement>(':scope > output') ?? null;
  if (linkedOut) {
    linkedOut.style.display = 'none';
    linkedOut.setAttribute('aria-hidden', 'true');
  }
  const scaleAttr = Number(slider.dataset.displayScale);
  const displayScale = Number.isFinite(scaleAttr) && scaleAttr > 0 ? scaleAttr : 1;
  const formatVal = (rawVal: string): string => {
    const sep = getLocale() === 'en' ? '.' : ',';
    const normalized = rawVal.replace(',', '.');
    const n = Number(normalized);
    if (!Number.isFinite(n)) return sep === '.' ? normalized : normalized.replace('.', ',');
    if (displayScale !== 1) return String(Math.round(n * displayScale));
    return sep === '.' ? normalized : normalized.replace('.', ',');
  };
  let pair = pairs.get(slider);
  if (!pair) {
    const wrapper = document.createElement('span');
    wrapper.className = 'kr-num-control';
    wrapper.style.setProperty('display', 'inline-flex', 'important');
    wrapper.style.setProperty('align-items', 'center');
    wrapper.style.setProperty('flex', '0 0 auto');
    wrapper.style.setProperty('margin', '0 0 0 6px');
    const field = document.createElement('input');
    field.type = 'text'; field.inputMode = 'decimal';
    field.className = 'kr-numeric-value';
    const fallbackSliderName = loc('Glidebryter', 'Slider', 'Sirdán');
    const sliderLabel = slider.getAttribute('aria-label') || slider.id || fallbackSliderName;
    field.setAttribute(
      'aria-label',
      loc(`${sliderLabel}: skriv verdi`, `${sliderLabel}: type value`, `${sliderLabel}: čále árvvu`),
    );
    field.title = loc(
      'Klikk for å skrive tallverdi (Enter bekrefter)',
      'Click to type numeric value (Enter confirms)',
      'Coahkkal čállit lohkoárvvu (Enter nannema)',
    );
    field.style.setProperty('display', 'inline-block', 'important');
    field.style.setProperty('visibility', 'visible', 'important');
    field.style.setProperty('opacity', '1', 'important');
    field.style.setProperty('width', '58px', 'important');
    field.style.setProperty('min-width', '58px', 'important');
    field.style.setProperty('height', '24px', 'important');
    field.style.setProperty('position', 'static', 'important');
    field.style.setProperty('pointer-events', 'auto', 'important');
    field.style.cssText += ';box-sizing:border-box;padding:2px 6px;border:1px solid rgba(255,255,255,0.22);border-radius:5px;background:#1a1a1a;color:#f0f0f0;text-align:right;font-variant-numeric:tabular-nums;font-size:11.5px;cursor:text;';
    const sync = () => { if (document.activeElement !== field) field.value = formatVal(slider.value); };
    let skipBlur = false;
    const commit = () => {
      if (skipBlur) { skipBlur = false; sync(); return; }
      const input = field.value.trim().replace(/\u2212/g, '-').replace(',', '.');
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(input)) { sync(); return; }
      let v = Number(input);
      if (!Number.isFinite(v)) { sync(); return; }
      if (displayScale !== 1) v = v / displayScale;
      const min = slider.min === '' ? 0 : Number(slider.min);
      const max = slider.max === '' ? 100 : Number(slider.max);
      const step = slider.step === 'any' || slider.step === '' ? 0 : Number(slider.step);
      if (Number.isFinite(min)) v = Math.max(min, v);
      if (Number.isFinite(max)) v = Math.min(max, v);
      if (step > 0 && Number.isFinite(step)) {
        const base = Number.isFinite(min) ? min : 0;
        v = base + Math.round((v - base) / step) * step;
      }
      slider.value = String(Number(v.toFixed(8)));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      sync();
    };
    field.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); field.blur(); }
      if (e.key === 'Escape') { e.preventDefault(); skipBlur = true; field.blur(); sync(); }
    });
    field.addEventListener('blur', commit);
    slider.addEventListener('input', sync);
    slider.addEventListener('change', sync);
    wrapper.append(field);
    pair = { wrapper, field };
    pairs.set(slider, pair);
  }
  // Reinsert if image loading / layout has removed or moved the field.
  if (!pair.wrapper.contains(pair.field)) {
    pair.wrapper.replaceChildren(pair.field);
  }
  if (pair.wrapper.previousElementSibling !== slider || pair.wrapper.parentElement !== slider.parentElement) {
    slider.insertAdjacentElement('afterend', pair.wrapper);
  }
  if (document.activeElement !== pair.field) pair.field.value = formatVal(slider.value);
}

let boundDialog: HTMLDialogElement | null = null;
let dialogOpenObserver: MutationObserver | null = null;
let activeContentObserver: MutationObserver | null = null;
let activeEventCleanup: (() => void) | null = null;
let scanScheduled = false;

export function syncNegativeNumericInputs(dialog?: HTMLDialogElement | null): void {
  if (typeof document === 'undefined') return;
  const dlg = dialog ?? boundDialog ?? document.querySelector<HTMLDialogElement>('#kr-negative-dialog');
  if (!isDialogOpen(dlg)) return;
  dlg.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(attachNumber);
}

function scheduleActiveScan(dlg: HTMLDialogElement): void {
  if (scanScheduled) return;
  scanScheduled = true;
  queueMicrotask(() => {
    scanScheduled = false;
    if (isDialogOpen(dlg)) syncNegativeNumericInputs(dlg);
  });
}

function teardownActiveObserver(): void {
  if (activeContentObserver) {
    activeContentObserver.disconnect();
    activeContentObserver = null;
  }
  if (activeEventCleanup) {
    activeEventCleanup();
    activeEventCleanup = null;
  }
}

function syncDialogActiveState(dlg: HTMLDialogElement): void {
  if (isDialogOpen(dlg)) {
    syncNegativeNumericInputs(dlg);
    if (!activeContentObserver && typeof MutationObserver !== 'undefined') {
      // Active only while open: markup swaps (childList) and programmatic slider updates, which
      // always rewrite the paired <output> text (characterData/childList), trigger one coalesced scan.
      activeContentObserver = new MutationObserver(() => scheduleActiveScan(dlg));
      activeContentObserver.observe(dlg, { childList: true, subtree: true, characterData: true });
    }
    if (!activeEventCleanup) {
      // Preset buttons / undo / reset change slider.value programmatically without DOM mutations.
      const onUserAction = (): void => scheduleActiveScan(dlg);
      const onDeferredAction = (): void => { setTimeout(() => scheduleActiveScan(dlg), 0); };
      dlg.addEventListener('input', onUserAction);
      dlg.addEventListener('change', onUserAction);
      dlg.addEventListener('click', onDeferredAction);
      dlg.addEventListener('keyup', onDeferredAction);
      activeEventCleanup = () => {
        dlg.removeEventListener('input', onUserAction);
        dlg.removeEventListener('change', onUserAction);
        dlg.removeEventListener('click', onDeferredAction);
        dlg.removeEventListener('keyup', onDeferredAction);
      };
    }
  } else {
    teardownActiveObserver();
  }
}

/** Lazily binds an open-attribute observer directly to `#kr-negative-dialog` (no `document.body` subtree observer or 300ms poll). */
export function bindNegativeDialogNumericInputs(dialog?: HTMLDialogElement | null): void {
  if (typeof document === 'undefined') return;
  const target = dialog ?? document.querySelector<HTMLDialogElement>('#kr-negative-dialog');
  if (!target) {
    teardownActiveObserver();
    if (dialogOpenObserver) {
      dialogOpenObserver.disconnect();
      dialogOpenObserver = null;
    }
    boundDialog = null;
    return;
  }
  if (target !== boundDialog) {
    teardownActiveObserver();
    if (dialogOpenObserver) {
      dialogOpenObserver.disconnect();
      dialogOpenObserver = null;
    }
    boundDialog = target;
    if (typeof MutationObserver !== 'undefined') {
      dialogOpenObserver = new MutationObserver(() => syncDialogActiveState(target));
      dialogOpenObserver.observe(target, { attributes: true, attributeFilter: ['open'] });
    }
    target.addEventListener('close', () => syncDialogActiveState(target));
  }
  syncDialogActiveState(target);
}

if (typeof document !== 'undefined') {
  const start = () => {
    bindNegativeDialogNumericInputs();
    if (typeof window !== 'undefined') {
      window.addEventListener('kornrom:negative-opened', () => bindNegativeDialogNumericInputs());
      window.addEventListener('kornrom:negative-closed', () => {
        if (boundDialog) syncDialogActiveState(boundDialog);
      });
    }
    // Lightweight direct-children-only observer (subtree: false) in case #kr-negative-dialog is appended directly to body.
    if (document.body && typeof MutationObserver !== 'undefined') {
      const rootChildObserver = new MutationObserver((records) => {
        for (const rec of records) {
          for (const node of Array.from(rec.addedNodes)) {
            if (node instanceof HTMLElement && node.id === 'kr-negative-dialog') {
              bindNegativeDialogNumericInputs(node as HTMLDialogElement);
              return;
            }
          }
          for (const node of Array.from(rec.removedNodes)) {
            if (node === boundDialog) {
              bindNegativeDialogNumericInputs(null);
              return;
            }
          }
        }
      });
      rootChildObserver.observe(document.body, { childList: true });
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}