// NEGATIVLAB8N-STABLE: persistent editable numeric inputs for Negative Lab sliders.
// The dialog may replace its control markup after image loading. Reattach as needed.
type Pair = { wrapper: HTMLSpanElement; field: HTMLInputElement };
const pairs = new WeakMap<HTMLInputElement, Pair>();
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
    const n = Number(rawVal);
    if (!Number.isFinite(n)) return rawVal.replace('.', ',');
    if (displayScale !== 1) return String(Math.round(n * displayScale));
    return rawVal.replace('.', ',');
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
    field.setAttribute('aria-label', `${slider.getAttribute('aria-label') || slider.id || 'Glidebryter'}: skriv verdi`);
    field.title = 'Klikk for å skrive tallverdi (Enter bekrefter)';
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
      const input = field.value.trim().replace(',', '.');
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
  if (pair.wrapper.previousElementSibling !== slider || pair.wrapper.parentElement !== slider.parentElement) {
    slider.insertAdjacentElement('afterend', pair.wrapper);
  }
  if (document.activeElement !== pair.field) pair.field.value = formatVal(slider.value);
}
function scanNumeric(): void {
  const dlg = document.querySelector<HTMLDialogElement>('#kr-negative-dialog[open]');
  if (!dlg) return;
  dlg.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(attachNumber);
}
if (typeof document !== 'undefined') {
  let scheduled = false;
  let polling: number | null = null;
  const syncWatcher = () => {
    const hasOpen = document.querySelector('#kr-negative-dialog[open]') !== null;
    if (hasOpen && polling === null) {
      scanNumeric();
      // Only poll while a dialog is actually open (programmatic value updates do not emit events).
      polling = window.setInterval(scanNumeric, 300);
    } else if (!hasOpen && polling !== null) {
      window.clearInterval(polling);
      polling = null;
    }
  };
  const scheduleSync = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      syncWatcher();
    });
  };
  const start = () => {
    syncWatcher();
    const observer = new MutationObserver(scheduleSync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}