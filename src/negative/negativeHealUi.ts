// UX-4.1: Selvstendig UI-modul for støv- og flekkfjerning i Negativlab.
import { sanitizeHealSpots, type HealSpot } from './negativeHeal';

export interface HealPanelController {
  root: HTMLDivElement;
  isActive(): boolean;
  setActive(on: boolean): void;
  getSpots(): HealSpot[];
  setSpots(spots: unknown): void;
  addSpotAt(xNorm: number, yNorm: number): number;
  adjustRadius(delta: number): number;
  onActiveChange?: (active: boolean) => void;
}

export function createHealPanel(opts: {
  onBeforeActivate: () => void;
  onSpotsChange: () => void;
  onStatus: (text: string) => void;
}): HealPanelController {
  let spots: HealSpot[] = [];
  let active = false;

  const root = document.createElement('div');
  root.className = 'kr-neg-heal';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = 'Støvfjerning: av';
  toggle.setAttribute('aria-pressed', 'false');

  const radiusRow = document.createElement('label');
  radiusRow.textContent = 'Størrelse';
  const radius = document.createElement('input');
  radius.type = 'range';
  radius.min = '0.004';
  radius.max = '0.035';
  radius.step = '0.002';
  radius.value = '0.01';
  const radiusOut = document.createElement('output');
  radiusOut.textContent = '10';
  radius.addEventListener('input', () => {
    radiusOut.textContent = String(Math.round(Number(radius.value) * 1000));
  });
  radiusRow.append(radius, radiusOut);

  const info = document.createElement('span');
  info.className = 'kr-neg-heal-info';
  info.textContent = '0 flekker';

  const undo = document.createElement('button');
  undo.type = 'button';
  undo.textContent = 'Angre siste';
  undo.disabled = true;

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Tøm alle';
  clear.disabled = true;

  const actions = document.createElement('div');
  actions.className = 'kr-neg-preset-row';
  actions.append(undo, clear);

  const updateUi = (): void => {
    info.textContent = spots.length === 1 ? '1 flekk' : `${spots.length} flekker`;
    undo.disabled = spots.length === 0;
    clear.disabled = spots.length === 0;
  };

  const setActive = (on: boolean): void => {
    active = on;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.classList.toggle('is-primary', on);
    toggle.textContent = on ? 'Støvfjerning: på (Esc)' : 'Støvfjerning: av';
    if (on) {
      opts.onBeforeActivate();
      opts.onStatus('Støvfjerning aktiv: klikk på støv eller flekk ([ / ] endrer størrelse, Esc avslutter).');
    }
    controller.onActiveChange?.(on);
  };

  toggle.addEventListener('click', () => setActive(!active));
  undo.addEventListener('click', () => {
    if (spots.length === 0) return;
    spots = spots.slice(0, -1);
    updateUi();
    opts.onSpotsChange();
  });
  clear.addEventListener('click', () => {
    if (spots.length === 0) return;
    spots = [];
    updateUi();
    opts.onSpotsChange();
  });

  root.append(toggle, radiusRow, info, actions);

  const controller: HealPanelController = {
    root,
    isActive: () => active,
    setActive,
    getSpots: () => spots.map((s) => ({ ...s })),
    setSpots: (raw) => {
      spots = sanitizeHealSpots(raw);
      updateUi();
    },
    addSpotAt: (xNorm, yNorm) => {
      spots = sanitizeHealSpots([...spots, { x: xNorm, y: yNorm, r: Number(radius.value) }]);
      updateUi();
      opts.onSpotsChange();
      return spots.length;
    },
    adjustRadius: (delta) => {
      const next = Math.min(0.035, Math.max(0.004, Number(radius.value) + delta));
      radius.value = String(Number(next.toFixed(3)));
      radiusOut.textContent = String(Math.round(next * 1000));
      return Math.round(next * 1000);
    },
  };
  return controller;
}
