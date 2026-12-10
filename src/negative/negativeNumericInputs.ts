// NEGATIVLAB8M-NUMERIC: editable values for all range controls in Negative Lab.
// Event delegation and polling keep fields in sync with programmatic resets / saved settings.
const installed = new WeakSet<HTMLInputElement>();
function attach(slider: HTMLInputElement): void {
  if (installed.has(slider) || slider.closest('.kr-num-control')) return;
  const dialog = slider.closest('dialog');
  if (!dialog) return;
  installed.add(slider);
  const wrap = document.createElement('span');
  wrap.className = 'kr-num-control';
  wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;vertical-align:middle;margin-left:6px';
  const field = document.createElement('input');
  field.type = 'text'; field.inputMode = 'decimal';
  field.className = 'kr-numeric-value';
  field.style.cssText = 'width:72px;min-width:60px;box-sizing:border-box;padding:4px 6px;border:1px solid #888;border-radius:4px;background:Canvas;color:CanvasText';
  field.setAttribute('aria-label', `${slider.getAttribute('aria-label') || slider.id || 'Glidebryter'}: skriv verdi`);
  const format = (v: string): string => v.replace('.', ',');
  const sync = (): void => { if (document.activeElement !== field) field.value = format(slider.value); };
  const commit = (): void => {
    const raw = field.value.trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) { sync(); return; }
    let v = Number(raw);
    if (!Number.isFinite(v)) { sync(); return; }
    const min = slider.min === '' ? 0 : Number(slider.min);
    const max = slider.max === '' ? 100 : Number(slider.max);
    const step = slider.step === '' || slider.step === 'any' ? 0 : Number(slider.step);
    if (Number.isFinite(min)) v = Math.max(min, v);
    if (Number.isFinite(max)) v = Math.min(max, v);
    if (step > 0 && Number.isFinite(step)) {
      const base = Number.isFinite(min) ? min : 0;
      v = base + Math.round((v - base) / step) * step;
    }
    slider.value = String(Number(v.toFixed(8)));
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    field.blur(); sync();
  };
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); field.blur(); sync(); }
  });
  field.addEventListener('blur', commit);
  slider.addEventListener('input', sync);
  slider.addEventListener('change', sync);
  wrap.append(field);
  slider.insertAdjacentElement('afterend', wrap);
  sync();
}
function scan(): void {
  document.querySelectorAll<HTMLInputElement>('dialog input[type="range"]').forEach(attach);
}
if (typeof document !== 'undefined') {
  const observer = new MutationObserver(scan);
  const start = (): void => { observer.observe(document.body, { childList: true, subtree: true }); scan(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  // Values set in code during reset, preset, or navigation do not emit input events.
  window.setInterval(() => {
    document.querySelectorAll<HTMLInputElement>('dialog input[type="range"]').forEach((s) => {
      const field = s.nextElementSibling?.querySelector<HTMLInputElement>('.kr-numeric-value');
      if (field && document.activeElement !== field) field.value = s.value.replace('.', ',');
    });
  }, 250);
}