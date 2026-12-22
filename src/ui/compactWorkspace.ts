// Kornrom 31B-1: compact navigation, resizable inspector, existing zoom controls.
// Enhances DOM only: does not replace any existing event listeners.
import './compactWorkspace.css';
import { persistCatalogSetting } from '../util/catalogSettings';
const WIDTH_KEY = 'kornrom.inspectorWidth.v1';
const LEFT_WIDTH_KEY = 'kornrom.leftWidth.v1';
const VIS_KEY = 'kornrom.ui13.visibility.v1';
const clamp = (n: number): number => Math.max(260, Math.min(480, Math.round(n)));

export function initCompactWorkspace(): void {
  if (document.getElementById('kr31b-grip')) return;
  document.body.classList.add('kr31b');
  initWorkspacePanels();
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
      const v = String(width);
      try { localStorage.setItem(WIDTH_KEY, v); } catch { /* optional */ }
      persistCatalogSetting('workspace_inspector_width', v);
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


// UI-13 workspace: CSS Grid owns the widths; existing inspector grip stays intact.
function initWorkspacePanels(): void {
  const app = document.getElementById('app');
  const top = document.querySelector<HTMLElement>('.topbar');
  const left = document.querySelector<HTMLElement>('.panel.left');
  const right = document.querySelector<HTMLElement>('.panel.right');
  if (!app || !top || !left || !right || document.getElementById('kr13-panel-buttons')) return;
  const clampLeft = (n: number): number => Math.max(220, Math.min(400, Math.round(n)));
  let leftWidth = 260;
  try { const n = Number(localStorage.getItem(LEFT_WIDTH_KEY)); if (n >= 220 && n <= 400) leftWidth = n; } catch { /* optional */ }
  const saved = (() => { try { return JSON.parse(localStorage.getItem(VIS_KEY) || '{}') as { left?: boolean; right?: boolean }; } catch { return {}; } })();
  let showLeft = saved.left !== false;
  let showRight = saved.right !== false;
  const buttons = document.createElement('div');
  buttons.id = 'kr13-panel-buttons';
  buttons.setAttribute('role', 'group');
  buttons.setAttribute('aria-label', 'Arbeidsflate');
  const makeButton = (label: string, title: string, action: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.title = title;
    b.addEventListener('click', action); buttons.append(b); return b;
  };
  let focusRestore: {left: boolean; right: boolean} | null = null;
  const persist = (): void => {
    const json = JSON.stringify({left: showLeft, right: showRight});
    try { localStorage.setItem(VIS_KEY, json); } catch { /* optional */ }
    persistCatalogSetting('workspace_panel_visibility', json);
  };
  const refresh = (): void => {
    app.classList.toggle('kr13-hide-left', !showLeft);
    app.classList.toggle('kr13-hide-right', !showRight);
    document.documentElement.style.setProperty('--kr13-left-width', `${leftWidth}px`);
    leftButton.setAttribute('aria-pressed', String(showLeft));
    rightButton.setAttribute('aria-pressed', String(showRight));
    focusButton.setAttribute('aria-pressed', String(!showLeft && !showRight));
    window.dispatchEvent(new Event('resize'));
  };
  const leftButton = makeButton('Venstre', 'Vis eller skjul venstre panel', () => { showLeft = !showLeft; focusRestore = null; persist(); refresh(); });
  const focusButton = makeButton('Fokus', 'Fokusmodus: skjul eller gjenopprett begge paneler', () => {
    if (focusRestore) { showLeft = focusRestore.left; showRight = focusRestore.right; focusRestore = null; }
    else { focusRestore = {left: showLeft, right: showRight}; showLeft = false; showRight = false; }
    persist(); refresh();
  });
  const rightButton = makeButton('Høyre', 'Vis eller skjul høyre panel', () => { showRight = !showRight; focusRestore = null; persist(); refresh(); });
  top.append(buttons);
  const grip = document.createElement('div');
  grip.id = 'kr13-left-grip'; grip.tabIndex = 0;
  grip.setAttribute('role', 'separator'); grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-label', 'Juster bredden på venstre panel');
  grip.setAttribute('aria-valuemin', '220'); grip.setAttribute('aria-valuemax', '400');
  const setWidth = (n: number): void => { leftWidth = clampLeft(n); grip.setAttribute('aria-valuenow', String(leftWidth)); refresh(); };
  const saveWidth = (): void => {
    const v = String(leftWidth);
    try { localStorage.setItem(LEFT_WIDTH_KEY, v); } catch { /* optional */ }
    persistCatalogSetting('workspace_left_width', v);
  };
  let startX = 0; let startWidth = leftWidth;
  grip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    startX = ev.clientX; startWidth = leftWidth;
    grip.setPointerCapture(ev.pointerId); grip.classList.add('dragging'); ev.preventDefault();
  });
  grip.addEventListener('pointermove', (ev) => {
    if (grip.hasPointerCapture(ev.pointerId)) setWidth(startWidth + ev.clientX - startX);
  });
  const finish = (): void => { grip.classList.remove('dragging'); saveWidth(); };
  grip.addEventListener('pointerup', finish); grip.addEventListener('pointercancel', finish);
  grip.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault(); setWidth(leftWidth + (ev.key === 'ArrowRight' ? 10 : -10)); saveWidth();
  });
  left.append(grip);
  grip.setAttribute('aria-valuenow', String(leftWidth));
  refresh();
}
