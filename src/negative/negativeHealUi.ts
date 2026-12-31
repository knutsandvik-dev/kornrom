// UX-4.1 / Retusjering v2: Selvstendig UI-modul for støv-, flekk-, ripefjerning, Klone, Patch og Viskelær i Negativ.
import {
  DEFAULT_HEAL_FEATHER,
  DEFAULT_HEAL_OPACITY,
  distanceToHealSpot,
  sanitizeHealSpots,
  type HealMode,
  type HealSpot,
} from './negativeHeal';
import { t } from '../i18n';

export type NegRetouchMode = HealMode | 'erase';

export interface HealPanelController {
  root: HTMLDivElement;
  isActive(): boolean;
  setActive(on: boolean): void;
  getMode(): NegRetouchMode;
  setMode(mode: NegRetouchMode): void;
  getSource(): { x: number; y: number } | null;
  setSource(pt: { x: number; y: number } | null): void;
  getSpots(): HealSpot[];
  setSpots(spots: unknown): void;
  addSpotAt(xNorm: number, yNorm: number, x2Norm?: number, y2Norm?: number): number;
  removeAt(index: number): void;
  eraseNear(xNorm: number, yNorm: number, aspectW?: number, aspectH?: number): number;
  adjustRadius(delta: number): number;
  getRadius(): number;
  onActiveChange?: (active: boolean) => void;
}

export function createHealPanel(opts: {
  onBeforeActivate: () => void;
  onSpotsChange: () => void;
  onStatus: (text: string) => void;
}): HealPanelController {
  let spots: HealSpot[] = [];
  let active = false;
  let mode: NegRetouchMode = 'heal';
  let sourcePt: { x: number; y: number } | null = null;
  let feather = DEFAULT_HEAL_FEATHER;
  let opacity = DEFAULT_HEAL_OPACITY;

  const root = document.createElement('div');
  root.className = 'kr-neg-heal';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = t('nh.off');
  toggle.setAttribute('aria-pressed', 'false');

  const modesRow = document.createElement('div');
  modesRow.className = 'kr-spot-heal-modes';
  modesRow.setAttribute('role', 'group');
  modesRow.setAttribute('aria-label', t('heal.modesAria'));
  const modeBtns = new Map<NegRetouchMode, HTMLButtonElement>();
  const modeDefs: Array<{ id: NegRetouchMode; label: string; tip: string }> = [
    { id: 'heal', label: t('heal.mode.heal'), tip: t('heal.mode.healTip') },
    { id: 'patch', label: t('heal.mode.patch'), tip: t('heal.mode.patchTip') },
    { id: 'clone', label: t('heal.mode.clone'), tip: t('heal.mode.cloneTip') },
    { id: 'redeye', label: t('heal.mode.redeye'), tip: t('heal.mode.redeyeTip') },
    { id: 'erase', label: t('heal.mode.erase'), tip: t('heal.mode.eraseTip') },
  ];
  for (const def of modeDefs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kr-spot-heal-mode';
    b.dataset.mode = def.id;
    b.textContent = def.label;
    b.title = def.tip;
    b.setAttribute('aria-pressed', String(def.id === mode));
    b.addEventListener('click', () => {
      setMode(def.id);
      if (!active) setActive(true);
    });
    modeBtns.set(def.id, b);
    modesRow.append(b);
  }

  const radiusRow = document.createElement('label');
  radiusRow.textContent = t('nh.size');
  const radius = document.createElement('input');
  radius.type = 'range';
  radius.min = '0.004';
  radius.max = '0.035';
  radius.step = '0.002';
  radius.value = '0.01';
  radius.dataset.displayScale = '1000';
  radius.setAttribute('aria-label', t('nh.size'));
  const radiusOut = document.createElement('output');
  radiusOut.textContent = '10';
  radius.addEventListener('input', () => {
    radiusOut.textContent = String(Math.round(Number(radius.value) * 1000));
  });
  radiusRow.append(radius, radiusOut);

  const featherRow = document.createElement('label');
  featherRow.textContent = t('heal.feather');
  const featherInput = document.createElement('input');
  featherInput.type = 'range';
  featherInput.min = '0';
  featherInput.max = '100';
  featherInput.step = '5';
  featherInput.value = String(Math.round(feather * 100));
  const featherOut = document.createElement('output');
  featherOut.textContent = `${featherInput.value} %`;
  featherInput.addEventListener('input', () => {
    feather = Number(featherInput.value) / 100;
    featherOut.textContent = `${featherInput.value} %`;
  });
  featherRow.append(featherInput, featherOut);

  const opacityRow = document.createElement('label');
  opacityRow.textContent = t('heal.opacity');
  const opacityInput = document.createElement('input');
  opacityInput.type = 'range';
  opacityInput.min = '10';
  opacityInput.max = '100';
  opacityInput.step = '5';
  opacityInput.value = String(Math.round(opacity * 100));
  const opacityOut = document.createElement('output');
  opacityOut.textContent = `${opacityInput.value} %`;
  opacityInput.addEventListener('input', () => {
    opacity = Number(opacityInput.value) / 100;
    opacityOut.textContent = `${opacityInput.value} %`;
  });
  opacityRow.append(opacityInput, opacityOut);

  const info = document.createElement('span');
  info.className = 'kr-neg-heal-info';
  info.textContent = t('nh.many', { n: 0 });

  const undo = document.createElement('button');
  undo.type = 'button';
  undo.textContent = t('nh.undo');
  undo.disabled = true;

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = t('nh.clear');
  clear.disabled = true;

  const actions = document.createElement('div');
  actions.className = 'kr-neg-preset-row';
  actions.append(undo, clear);

  const updateUi = (): void => {
    info.textContent = spots.length === 1 ? t('nh.one') : t('nh.many', { n: spots.length });
    undo.disabled = spots.length === 0;
    clear.disabled = spots.length === 0;
  };

  const statusForMode = (): string => {
    if (mode === 'erase') return t('heal.status.erase');
    if (mode === 'redeye') return t('heal.status.redeye');
    if (mode === 'clone') return t('heal.status.clone');
    if (mode === 'patch') return t('heal.status.patch');
    return t('nh.activeStatus');
  };

  const setMode = (next: NegRetouchMode): void => {
    mode = next;
    for (const [id, b] of modeBtns) b.setAttribute('aria-pressed', String(id === next));
    if (active) opts.onStatus(statusForMode());
    controller.onActiveChange?.(active);
  };

  const setActive = (on: boolean): void => {
    active = on;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.classList.toggle('is-primary', on);
    toggle.textContent = on ? t('nh.on') : t('nh.off');
    if (on) {
      opts.onBeforeActivate();
      opts.onStatus(statusForMode());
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

  root.append(toggle, modesRow, radiusRow, featherRow, opacityRow, info, actions);

  const controller: HealPanelController = {
    root,
    isActive: () => active,
    setActive,
    getMode: () => mode,
    setMode,
    getSource: () => (sourcePt ? { ...sourcePt } : null),
    setSource: (pt) => {
      sourcePt = pt ? { x: pt.x, y: pt.y } : null;
      controller.onActiveChange?.(active);
    },
    getSpots: () => spots.map((s) => ({ ...s })),
    setSpots: (raw) => {
      spots = sanitizeHealSpots(raw);
      updateUi();
    },
    addSpotAt: (xNorm, yNorm, x2Norm, y2Norm) => {
      if (mode === 'erase') return spots.length;
      const r = Number(radius.value);
      const next: HealSpot = { x: xNorm, y: yNorm, r };
      if (mode !== 'redeye' && x2Norm !== undefined && y2Norm !== undefined && Math.hypot(x2Norm - xNorm, y2Norm - yNorm) > 0.004) {
        next.x2 = x2Norm;
        next.y2 = y2Norm;
      }
      if (mode === 'redeye') {
        next.mode = 'redeye';
      } else if (mode === 'clone' || mode === 'patch') {
        next.mode = mode;
        const src = sourcePt ?? {
          x: Math.min(0.98, Math.max(0.02, xNorm + r * 2.8 > 0.96 ? xNorm - r * 2.8 : xNorm + r * 2.8)),
          y: yNorm,
        };
        next.sx = src.x;
        next.sy = src.y;
      }
      if (Math.abs(feather - DEFAULT_HEAL_FEATHER) > 1e-4) next.feather = Math.round(feather * 100) / 100;
      if (Math.abs(opacity - DEFAULT_HEAL_OPACITY) > 1e-4) next.opacity = Math.round(opacity * 100) / 100;
      spots = sanitizeHealSpots([...spots, next]);
      updateUi();
      opts.onSpotsChange();
      return spots.length;
    },
    removeAt: (index) => {
      if (index < 0 || index >= spots.length) return;
      spots = spots.filter((_, i) => i !== index);
      updateUi();
      opts.onSpotsChange();
    },
    eraseNear: (xNorm, yNorm, aspectW = 1, aspectH = 1) => {
      const br = Number(radius.value);
      const next = spots.filter((s) => distanceToHealSpot(s, xNorm, yNorm, aspectW, aspectH) > s.r + br * 0.7);
      if (next.length !== spots.length) {
        spots = next;
        updateUi();
        opts.onSpotsChange();
      }
      return spots.length;
    },
    adjustRadius: (delta) => {
      const next = Math.min(0.035, Math.max(0.004, Number(radius.value) + delta));
      radius.value = String(Number(next.toFixed(3)));
      radiusOut.textContent = String(Math.round(next * 1000));
      return Math.round(next * 1000);
    },
    getRadius: () => Number(radius.value),
  };
  return controller;
}
