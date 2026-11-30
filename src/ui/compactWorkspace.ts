// Kornrom 31B-1: compact navigation, resizable inspector, existing zoom controls.
// Enhances DOM only: does not replace any existing event listeners.
import './compactWorkspace.css';
const WIDTH_KEY = 'kornrom.inspectorWidth.v1';
const clamp = (n: number): number => Math.max(260, Math.min(480, Math.round(n)));

export function initCompactWorkspace(): void {
  if (document.getElementById('kr31b-grip')) return;
  document.body.classList.add('kr31b');
  const right = document.querySelector<HTMLElement>('.panel.right, aside.right, #editor-panel');
  if (right) {
    let width = 320;
    try { const saved = Number(localStorage.getItem(WIDTH_KEY)); if (saved >= 260 && saved <= 480) width = saved; } catch { /* optional */ }
    document.documentElement.style.setProperty('--kr31b-panel-width', `${width}px`);
    const grip = document.createElement('div');
    grip.id = 'kr31b-grip'; grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-label', 'Juster bredden på redigeringspanelet');
    grip.setAttribute('aria-orientation', 'vertical'); grip.tabIndex = 0;
    let startX = 0; let startW = width;
    const setWidth = (n: number): void => {
      width = clamp(n);
      document.documentElement.style.setProperty('--kr31b-panel-width', `${width}px`);
      grip.setAttribute('aria-valuenow', String(width));
      window.dispatchEvent(new Event('resize'));
    };
    grip.setAttribute('aria-valuemin', '260'); grip.setAttribute('aria-valuemax', '480');
    grip.setAttribute('aria-valuenow', String(width));
    grip.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      startX = e.clientX; startW = width; grip.setPointerCapture(e.pointerId);
      grip.classList.add('dragging'); e.preventDefault();
    });
    grip.addEventListener('pointermove', e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      setWidth(startW + startX - e.clientX);
    });
    const finish = (): void => {
      grip.classList.remove('dragging');
      try { localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* optional */ }
    };
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', finish);
    grip.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); setWidth(width + (e.key === 'ArrowLeft' ? 10 : -10)); finish();
    });
    right.prepend(grip);
  }

  // Move original zoom buttons into a compact strip; preserve listeners and IDs.
  const zoom = ['zoom-fit', 'zoom-100', 'zoom-out', 'zoom-in', 'compare-toggle']
    .map(id => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
  if (zoom.length >= 2 && zoom.every(el => el.parentElement === zoom[0].parentElement)) {
    const parent = zoom[0].parentElement;
    if (parent) {
      const strip = document.createElement('div'); strip.className = 'kr31b-zoom';
      strip.setAttribute('role', 'group'); strip.setAttribute('aria-label', 'Zoom og sammenligning');
      parent.insertBefore(strip, zoom[0]);
      for (const el of zoom) strip.append(el);
    }
  }
}
