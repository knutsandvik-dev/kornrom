// Kategorisert arkfanesystem for høyre redigeringspanel (inspirert av RawTherapee / RapidRAW).
// Flytter eksisterende seksjoner i DOM uten å opprette glidere eller lyttere på nytt.
import './workflowLayout.css';
import { persistCatalogSetting } from '../util/catalogSettings';
import { getLocale, t } from '../i18n';
import { DEFAULT_SETTINGS, type DevelopSettings, type SliderGroup } from './settings';
import { IDENTITY_CURVE, curvesEqual } from './curve';
import { HSL_KEYS } from './hsl';

const MODE_KEY = 'kornrom.ui31.mode.v1';
const TAB_KEY = 'kornrom.ui31.activeTab.v1';
const SUB_COLLAPSED_KEY = 'kornrom.ui31.subCollapsed.v1';
const SIMPLE_GROUPS = new Set<string>(['basic', 'film', 'geometry']);

// Visuell fane-rekkefølge: rad 1 = kjernefanene (Enkel + Avansert), rad 2 = avanserte verktøy.
const GROUPS = [
  { id: 'basic', title: t('wf.basic'), shortTitle: t('wf.tab.basic'), match: /eksponering|lys|farge|hvitbalanse|hsl|tone|kurve|exposure|light|color|white balance|curve|vilgesbalánsa|tona|gárrá|gávva|ivdni|ivnnit/i },
  { id: 'film', title: t('wf.film'), shortTitle: t('wf.tab.film'), match: /preset|film|korn|grain|lut|halation|split|vignett|vignette|ovdaheivehus|ovdaásahus|filbma|gorna|juohke-tonen|vigneahtta/i },
  { id: 'geometry', title: t('wf.geometry'), shortTitle: t('wf.tab.geometry'), match: /utsnitt|beskjær|crop|straighten|geometri|geometry|rotasjon|rotate|čuohpa|njuolgga/i },
  { id: 'detail', title: t('wf.detail'), shortTitle: t('wf.tab.detail'), match: /detalj|detail|skarphet|sharp|støy|noise|detálj/i },
  { id: 'local', title: t('wf.local'), shortTitle: t('wf.tab.local'), match: /lokale|local|maske|mask|pensel|brush|gradert|radielt|báikkálaš/i },
  { id: 'raw', title: t('wf.raw'), shortTitle: t('wf.tab.raw'), match: /objektiv|lens|raw|fremkalling|development|objektiiva/i },
] as const;

type GroupId = (typeof GROUPS)[number]['id'];
export type WorkflowGroupId = GroupId;
type TabId = GroupId | 'other';

/** Stabil, språkuavhengig ID for hver redigeringsseksjon (SLIDER_GROUPS + Presets). */
export type DevGroupId =
  | 'presets' | 'crop' | 'wb' | 'tone' | 'curve' | 'color' | 'hsl' | 'local' | 'raw' | 'lens'
  | 'detail' | 'split' | 'film' | 'lut' | 'halation' | 'vignette' | 'grain' | 'other';

/** UX-03: eksplisitt seksjon → arbeidsflytgruppe (brukes som `data-wf-group`, ikke oversatte titler). */
export const DEV_GROUP_TO_WORKFLOW: Readonly<Record<DevGroupId, GroupId | 'other'>> = Object.freeze({
  presets: 'film',
  crop: 'geometry',
  wb: 'basic',
  tone: 'basic',
  curve: 'basic',
  color: 'basic',
  hsl: 'basic',
  local: 'local',
  raw: 'raw',
  lens: 'raw',
  detail: 'detail',
  split: 'film',
  film: 'film',
  lut: 'film',
  halation: 'film',
  vignette: 'film',
  grain: 'film',
  other: 'other',
});

const FIRST_SLIDER_TO_DEV_GROUP: Readonly<Record<string, DevGroupId>> = Object.freeze({
  temperature: 'wb',
  exposure: 'tone',
  vibrance: 'color',
  rawHighlight: 'raw',
  lensDistortion: 'lens',
  sharpAmount: 'detail',
  splitShadowHue: 'split',
  filmStrength: 'film',
  lutStrength: 'lut',
  halationAmount: 'halation',
  vignetteAmount: 'vignette',
  grainAmount: 'grain',
});

const DEFAULT_EXPANDED_SUBGROUPS = new Set<string>(['wb', 'tone', 'presets', 'film', 'crop', 'detail', 'local', 'raw', 'lens']);

const TAB_ICON_PATHS: Readonly<Record<TabId, string>> = Object.freeze({
  basic: '<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>',
  film: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 2.5v11M11 2.5v11M2 5.5h3M11 5.5h3M2 10.5h3M11 10.5h3"/>',
  geometry: '<path d="M4.5 1.5v9.5a1 1 0 0 0 1 1h9.5"/><path d="M1.5 4.5h9a1 1 0 0 1 1 1v9"/>',
  detail: '<path d="M8 2.2 13.8 13H2.2L8 2.2Z"/><path d="M8 6.4v3.4"/>',
  local: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none"/>',
  raw: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.1"/><path d="M8 2.5 10.2 6.5M13.5 8 9.8 10.2M2.5 8l3.7-2.2M8 13.5l-2.2-4"/>',
  other: '<circle cx="4" cy="8" r="1.2" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="8" r="1.2" fill="currentColor" stroke="none"/>',
});

/** Utleder en stabil seksjons-ID fra `extra` / første glider (aldri fra den oversatte tittelen). */
export function devGroupIdFor(group: Pick<SliderGroup, 'extra' | 'sliders'>): DevGroupId {
  switch (group.extra) {
    case 'crop': return 'crop';
    case 'curve': return 'curve';
    case 'hsl': return 'hsl';
    case 'local': return 'local';
    case 'film': return 'film';
    case 'lut': return 'lut';
    default: break;
  }
  const first = group.sliders[0]?.key;
  return (first && FIRST_SLIDER_TO_DEV_GROUP[first]) || 'other';
}

/** Arbeidsflytgruppe for en redigeringsseksjon; faller tilbake til tittel-ruting bare for ukjente seksjoner. */
export function workflowGroupForSliderGroup(group: Pick<SliderGroup, 'title' | 'extra' | 'sliders'>): GroupId | 'other' {
  const dev = devGroupIdFor(group);
  if (dev !== 'other') return DEV_GROUP_TO_WORKFLOW[dev];
  return routeWorkflowSection(group.title);
}

export type HiddenEditCategory = 'detail' | 'lens' | 'raw' | 'local';

const HIDDEN_CATEGORY_GROUP: Readonly<Record<HiddenEditCategory, GroupId>> = Object.freeze({
  detail: 'detail',
  lens: 'raw',
  raw: 'raw',
  local: 'local',
});

const DETAIL_KEYS = ['sharpAmount', 'sharpRadius', 'sharpMasking', 'noiseLuma', 'noiseColor', 'noiseDetail'] as const;
const LENS_KEYS = ['lensDistortion', 'lensVignette', 'lensVignetteMid', 'lensCA', 'lensDefringe', 'lensAutoCrop'] as const;
const RAW_KEYS = ['rawHighlight', 'rawWhiteBalance'] as const;
const BASIC_KEYS = ['temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'saturation', 'vibrance'] as const;
const FILM_KEYS = [
  'filmStrength', 'filmExposure', 'lutStrength', 'splitShadowSat', 'splitHighlightSat',
  'halationAmount', 'vignetteAmount', 'grainAmount',
] as const;
const GEOMETRY_KEYS = ['cropLeft', 'cropTop', 'cropWidth', 'cropHeight', 'angle', 'rotation', 'flipH'] as const;

/**
 * UX-12: Hvilke kategorier som er skjult i «Enkel»-modus og har ikke-standard redigeringer
 * (Detalj/støy, Objektiv, RAW, Lokale masker/flekkfjerning).
 */
export function hiddenEditCategories(
  settings: Readonly<DevelopSettings>,
  visibleGroups: ReadonlySet<string> = SIMPLE_GROUPS,
): HiddenEditCategory[] {
  const out: HiddenEditCategory[] = [];
  const changed = (keys: readonly (keyof DevelopSettings)[]): boolean =>
    keys.some((k) => settings[k] !== DEFAULT_SETTINGS[k]);
  const edited: Record<HiddenEditCategory, boolean> = {
    detail: changed(DETAIL_KEYS),
    lens: changed(LENS_KEYS) || settings.lensProfile != null,
    raw: changed(RAW_KEYS),
    local: (settings.masks?.length ?? 0) > 0 || (settings.spotHeals?.length ?? 0) > 0,
  };
  for (const cat of ['detail', 'lens', 'raw', 'local'] as const) {
    if (edited[cat] && !visibleGroups.has(HIDDEN_CATEGORY_GROUP[cat])) out.push(cat);
  }
  return out;
}

/** Computes which workflow category tabs have non-default adjustments for active tab dots. */
export function editedWorkflowGroups(settings: Readonly<DevelopSettings>): Set<GroupId> {
  const changed = (keys: readonly (keyof DevelopSettings)[]): boolean =>
    keys.some((k) => settings[k] !== DEFAULT_SETTINGS[k]);
  const out = new Set<GroupId>();
  if (
    changed(BASIC_KEYS) ||
    !curvesEqual(settings.curve, IDENTITY_CURVE) ||
    HSL_KEYS.some((k) => settings[k] !== DEFAULT_SETTINGS[k])
  ) {
    out.add('basic');
  }
  if (changed(FILM_KEYS) || Boolean(settings.filmStock) || Boolean(settings.lut)) {
    out.add('film');
  }
  if (changed(GEOMETRY_KEYS)) out.add('geometry');
  if (changed(DETAIL_KEYS)) out.add('detail');
  if ((settings.masks?.length ?? 0) > 0 || (settings.spotHeals?.length ?? 0) > 0) out.add('local');
  if (changed(RAW_KEYS) || changed(LENS_KEYS) || settings.lensProfile != null) out.add('raw');
  return out;
}

/** UX-12: antall skjulte kategorier med redigeringer for en gitt modus (0 i «Avansert»). */
export function countHiddenEdits(settings: Readonly<DevelopSettings>, mode: 'simple' | 'advanced'): number {
  return mode === 'simple' ? hiddenEditCategories(settings).length : 0;
}

function hiddenEditsLabel(n: number): string {
  const l = getLocale();
  if (l === 'en') return n === 1 ? '1 hidden adjustment group with edits' : `${n} hidden adjustment groups with edits`;
  if (l === 'se') return `${n} čihkkojuvvon heivehusjoavku main leat rievdadusat`;
  return n === 1 ? '1 skjult justeringsgruppe med endringer' : `${n} skjulte justeringsgrupper med endringer`;
}

export interface WorkflowLayoutHandle {
  readonly mode: () => 'simple' | 'advanced';
  /** Oppdaterer «Avansert · N»-merket; vises bare i «Enkel»-modus når N > 0. */
  setHiddenEdits(count: number): void;
  /** Beregner og viser merket + aktive fane-indikatorer direkte fra redigeringsinnstillingene. */
  syncHiddenEdits(settings: Readonly<DevelopSettings>): number;
  /** Returns currently selected workflow category tab. */
  activeTab?(): TabId;
  /** Switches active workflow category tab (promoting to Advanced if needed for Detail/Masks/RAW). */
  selectTab?(tab: WorkflowGroupId): void;
}

/** Ruter en redigeringsseksjonstittel til riktig arbeidsflytgruppe. */
export function routeWorkflowSection(title: string): GroupId | 'other' {
  // Match spesifikke Filmlook-seksjoner (f.eks. «Fargeprofil (LUT)») før den brede «farge»-regelen i Lys og farge.
  const filmGroup = GROUPS.find(g => g.id === 'film');
  const target = (filmGroup && filmGroup.match.test(title))
    ? filmGroup
    : GROUPS.find(g => g.match.test(title));
  return target ? target.id : 'other';
}

export const WORKFLOW_SIMPLE_GROUPS: ReadonlySet<string> = SIMPLE_GROUPS;

function readJsonMap(storageKey: string): Record<string, boolean> {
  try {
    const x: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

function makeTabIcon(id: TabId): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.35');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('kr31-tab-icon');
  svg.innerHTML = TAB_ICON_PATHS[id];
  return svg;
}

export function applyWorkflowLayout(container: HTMLElement): WorkflowLayoutHandle | null {
  if (container.querySelector('.kr31-workflow')) return null;
  const sections = Array.from(container.querySelectorAll<HTMLElement>(':scope > .develop-group'));
  if (!sections.length) return null;

  const wrapper = document.createElement('div');
  wrapper.className = 'kr31-workflow kr31-tabbed';

  const tabBar = document.createElement('div');
  tabBar.className = 'kr31-tabbar';
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', t('wf.tabListAria'));

  const bins = new Map<TabId, HTMLDivElement>();
  const details = new Map<TabId, HTMLDetailsElement>();
  const tabBtns = new Map<TabId, HTMLButtonElement>();
  const tabDots = new Map<TabId, HTMLSpanElement>();
  const metaList: Array<{ id: TabId; title: string; shortTitle: string }> = [
    ...GROUPS.map((g) => ({ id: g.id as TabId, title: g.title, shortTitle: g.shortTitle })),
    { id: 'other', title: t('wf.other'), shortTitle: t('wf.tab.other') },
  ];

  for (const group of metaList) {
    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'kr31-tab-btn';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.id = `kr31-tab-${group.id}`;
    tabBtn.dataset.tab = group.id;
    tabBtn.title = group.title;
    const labelSpan = document.createElement('span');
    labelSpan.className = 'kr31-tab-label';
    labelSpan.textContent = group.shortTitle;
    const dot = document.createElement('span');
    dot.className = 'kr31-tab-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.hidden = true;
    tabBtn.append(makeTabIcon(group.id), labelSpan, dot);
    tabBar.append(tabBtn);
    tabBtns.set(group.id, tabBtn);
    tabDots.set(group.id, dot);

    const d = document.createElement('details');
    d.className = 'kr31-accordion';
    d.dataset.group = group.id;
    d.dataset.wfGroup = group.id;
    d.open = true;
    d.setAttribute('role', 'tabpanel');
    d.setAttribute('aria-labelledby', tabBtn.id);
    const summary = document.createElement('summary');
    summary.textContent = group.title;
    const body = document.createElement('div');
    body.className = 'kr31-body';
    d.append(summary, body);
    wrapper.append(d);
    bins.set(group.id, body);
    details.set(group.id, d);
  }

  for (const section of sections) {
    // UX-03: ruter primært på eksplisitt `data-wf-group`; tittel-regex er bare reserve for uannoterte seksjoner.
    const explicit = section.dataset.wfGroup as TabId | undefined;
    const id: TabId = explicit && bins.has(explicit)
      ? explicit
      : routeWorkflowSection(section.querySelector('h3')?.textContent?.trim() ?? '');
    section.dataset.wfRouted = explicit && id === explicit ? 'dataset' : 'title';
    bins.get(id)!.append(section);
  }

  // Gjør undermoduler i hver fane (f.eks. Kurve, Farge, HSL, Split, LUT, Halation, Vignett, Korn)
  // sammenleggbare på klikk i `<h3>` så ingen fane får lang vertikal liste.
  const subCollapsed = readJsonMap(SUB_COLLAPSED_KEY);
  for (const [tabId, body] of bins) {
    const kids = Array.from(body.querySelectorAll<HTMLElement>(':scope > .develop-group'));
    if (kids.length <= 1) continue;
    for (const sec of kids) {
      const devId = sec.dataset.devGroup;
      const key = `${tabId}:${devId ?? sec.querySelector('h3')?.textContent?.trim() ?? ''}`;
      const defaultOpen = devId ? DEFAULT_EXPANDED_SUBGROUPS.has(devId) : true;
      const isCollapsed = typeof subCollapsed[key] === 'boolean' ? subCollapsed[key]! : !defaultOpen;
      const h3 = sec.querySelector<HTMLElement>(':scope > h3');
      if (!h3) continue;
      sec.classList.add('kr31-subcard');
      h3.classList.add('kr31-subhead');
      h3.setAttribute('role', 'button');
      h3.tabIndex = 0;
      const setCollapsed = (collapsed: boolean, persist: boolean): void => {
        sec.classList.toggle('kr31-sub-collapsed', collapsed);
        h3.setAttribute('aria-expanded', String(!collapsed));
        if (persist) {
          const cur = readJsonMap(SUB_COLLAPSED_KEY);
          cur[key] = collapsed;
          try { localStorage.setItem(SUB_COLLAPSED_KEY, JSON.stringify(cur)); } catch { /* optional */ }
        }
      };
      setCollapsed(isCollapsed, false);
      const toggle = (): void => setCollapsed(!sec.classList.contains('kr31-sub-collapsed'), true);
      h3.addEventListener('click', toggle);
      h3.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          toggle();
        }
      });
    }
  }

  // Enkel / Avansert-bryter øverst over faneradene.
  let mode: 'simple' | 'advanced' = 'simple';
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'simple' || saved === 'advanced') mode = saved;
  } catch { /* optional preference */ }

  let activeTab: TabId = 'basic';
  try {
    const savedTab = localStorage.getItem(TAB_KEY) as TabId | null;
    if (savedTab && bins.has(savedTab)) activeTab = savedTab;
  } catch { /* optional preference */ }

  const isTabAvailable = (id: TabId): boolean => {
    const hasContent = Boolean(bins.get(id)?.childElementCount);
    if (!hasContent) return false;
    if (mode === 'simple') return SIMPLE_GROUPS.has(id);
    return true;
  };

  const syncTabsAndPanels = (saveTab: boolean): void => {
    if (!isTabAvailable(activeTab)) {
      const firstAvail = metaList.find((m) => isTabAvailable(m.id));
      activeTab = firstAvail ? firstAvail.id : 'basic';
    }
    for (const m of metaList) {
      const avail = isTabAvailable(m.id);
      const selected = avail && m.id === activeTab;
      const btn = tabBtns.get(m.id)!;
      const panel = details.get(m.id)!;
      btn.hidden = !avail;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
      if (selected) panel.open = true;
    }
    if (saveTab) {
      try { localStorage.setItem(TAB_KEY, activeTab); } catch { /* optional */ }
    }
  };

  for (const m of metaList) {
    const btn = tabBtns.get(m.id)!;
    btn.addEventListener('click', () => {
      activeTab = m.id;
      syncTabsAndPanels(true);
    });
    btn.addEventListener('keydown', (ev) => {
      const visibleTabs = metaList.map((x) => tabBtns.get(x.id)!).filter((b) => !b.hidden);
      const idx = visibleTabs.indexOf(btn);
      if (idx < 0) return;
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % visibleTabs.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = visibleTabs.length - 1;
      if (nextIdx < 0) return;
      ev.preventDefault();
      const targetBtn = visibleTabs[nextIdx]!;
      activeTab = targetBtn.dataset.tab as TabId;
      syncTabsAndPanels(true);
      targetBtn.focus();
    });
  }

  const modeBar = document.createElement('div');
  modeBar.className = 'kr-mode-switch';
  modeBar.setAttribute('role', 'group');
  modeBar.setAttribute('aria-label', t('wf.levelAria'));
  const simpleBtn = document.createElement('button');
  simpleBtn.type = 'button';
  simpleBtn.textContent = t('wf.simple');
  const advBtn = document.createElement('button');
  advBtn.type = 'button';
  advBtn.className = 'kr-wf-advanced-btn';
  const advLabel = document.createElement('span');
  advLabel.className = 'kr-wf-advanced-label';
  advLabel.textContent = t('wf.advanced');
  const advSep = document.createElement('span');
  advSep.className = 'kr-wf-hidden-sep';
  advSep.setAttribute('aria-hidden', 'true');
  advSep.hidden = true;
  const advBadge = document.createElement('span');
  advBadge.className = 'kr-wf-hidden-badge';
  advBadge.setAttribute('aria-hidden', 'true');
  advBadge.hidden = true;
  advBtn.append(advLabel, advSep, advBadge);
  let hiddenEdits = 0;
  const renderHiddenBadge = (): void => {
    const show = mode === 'simple' && hiddenEdits > 0;
    advSep.hidden = !show;
    advSep.textContent = show ? ' · ' : '';
    advBadge.hidden = !show;
    advBadge.textContent = show ? String(hiddenEdits) : '';
    modeBar.dataset.hiddenEdits = String(show ? hiddenEdits : 0);
    if (show) {
      const desc = hiddenEditsLabel(hiddenEdits);
      advBtn.setAttribute('aria-label', `${t('wf.advanced')} · ${desc}`);
      advBtn.title = desc;
    } else {
      advBtn.removeAttribute('aria-label');
      advBtn.title = '';
    }
  };
  const applyMode = (next: 'simple' | 'advanced', save: boolean): void => {
    mode = next;
    simpleBtn.setAttribute('aria-pressed', String(mode === 'simple'));
    advBtn.setAttribute('aria-pressed', String(mode === 'advanced'));
    syncTabsAndPanels(false);
    renderHiddenBadge();
    if (save) {
      try { localStorage.setItem(MODE_KEY, mode); } catch { /* optional preference */ }
      persistCatalogSetting('editor_mode', mode);
    }
  };
  simpleBtn.addEventListener('click', () => applyMode('simple', true));
  advBtn.addEventListener('click', () => applyMode('advanced', true));
  modeBar.append(simpleBtn, advBtn);
  applyMode(mode, false);

  const head = document.createElement('div');
  head.className = 'kr31-workflow-head';
  head.append(modeBar, tabBar);

  // Insert at original position, before action buttons, preserving all handlers.
  container.prepend(head, wrapper);

  return {
    mode: () => mode,
    activeTab: () => activeTab,
    selectTab(tab: WorkflowGroupId): void {
      if (!SIMPLE_GROUPS.has(tab) && mode === 'simple') applyMode('advanced', true);
      activeTab = tab;
      syncTabsAndPanels(true);
    },
    setHiddenEdits(count: number): void {
      const next = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
      if (next === hiddenEdits) return;
      hiddenEdits = next;
      renderHiddenBadge();
    },
    syncHiddenEdits(settings: Readonly<DevelopSettings>): number {
      const editedTabs = editedWorkflowGroups(settings);
      for (const [id, dot] of tabDots) {
        const active = id !== 'other' && editedTabs.has(id);
        dot.hidden = !active;
        tabBtns.get(id)?.classList.toggle('is-edited', active);
      }
      const n = hiddenEditCategories(settings).length;
      this.setHiddenEdits(n);
      return mode === 'simple' ? n : 0;
    },
  };
}
