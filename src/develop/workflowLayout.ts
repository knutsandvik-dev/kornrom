// Trinn 31: kompakt, sammenleggbar redigeringsflyt.
// Flytter eksisterende seksjoner i DOM. Ingen glidere eller lyttere opprettes på nytt.
import './workflowLayout.css';
import { persistCatalogSetting } from '../util/catalogSettings';
import { getLocale, t } from '../i18n';
import { DEFAULT_SETTINGS, type DevelopSettings, type SliderGroup } from './settings';

const KEY = 'kornrom.ui31.open.v1';
const MODE_KEY = 'kornrom.ui31.mode.v1';
const SIMPLE_GROUPS = new Set<string>(['basic', 'film', 'geometry']);
const GROUPS = [
  { id: 'basic', title: t('wf.basic'), defaultOpen: true, match: /eksponering|lys|farge|hvitbalanse|hsl|tone|kurve|exposure|light|color|white balance|curve|vilgesbalánsa|tona|gárrá|gávva|ivdni|ivnnit/i },
  { id: 'film', title: t('wf.film'), defaultOpen: false, match: /preset|film|korn|grain|lut|halation|split|vignett|vignette|ovdaheivehus|ovdaásahus|filbma|gorna|juohke-tonen|vigneahtta/i },
  { id: 'local', title: t('wf.local'), defaultOpen: false, match: /lokale|local|maske|mask|pensel|brush|gradert|radielt|báikkálaš/i },
  { id: 'detail', title: t('wf.detail'), defaultOpen: false, match: /detalj|detail|skarphet|sharp|støy|noise|detálj/i },
  { id: 'raw', title: t('wf.raw'), defaultOpen: false, match: /objektiv|lens|raw|fremkalling|development|objektiiva/i },
  { id: 'geometry', title: t('wf.geometry'), defaultOpen: false, match: /utsnitt|beskjær|crop|straighten|geometri|geometry|rotasjon|rotate|čuohpa|njuolgga/i },
] as const;

type GroupId = (typeof GROUPS)[number]['id'];
export type WorkflowGroupId = GroupId;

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
  /** Beregner og viser merket direkte fra redigeringsinnstillingene. */
  syncHiddenEdits(settings: Readonly<DevelopSettings>): number;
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

function stored(): Record<string, boolean> {
  try { const x: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, boolean> : {}; }
  catch { return {}; }
}

export function applyWorkflowLayout(container: HTMLElement): WorkflowLayoutHandle | null {
  if (container.querySelector('.kr31-workflow')) return null;
  const sections = Array.from(container.querySelectorAll<HTMLElement>(':scope > .develop-group'));
  if (!sections.length) return null;
  const state = stored();
  const wrapper = document.createElement('div');
  wrapper.className = 'kr31-workflow';
  const bins = new Map<GroupId, HTMLDivElement>();
  const details = new Map<GroupId, HTMLDetailsElement>();
  for (const group of GROUPS) {
    const d = document.createElement('details');
    d.className = 'kr31-accordion';
    d.dataset.group = group.id;
    d.dataset.wfGroup = group.id;
    d.open = typeof state[group.id] === 'boolean' ? state[group.id] : group.defaultOpen;
    const summary = document.createElement('summary');
    summary.textContent = group.title;
    const body = document.createElement('div');
    body.className = 'kr31-body';
    d.append(summary, body);
    d.addEventListener('toggle', () => {
      const values = stored(); values[group.id] = d.open;
      const json = JSON.stringify(values);
      try { localStorage.setItem(KEY, json); } catch { /* optional preference */ }
      persistCatalogSetting('workflow_open', json);
    });
    wrapper.append(d);
    bins.set(group.id, body);
    details.set(group.id, d);
  }
  const other = document.createElement('details');
  other.className = 'kr31-accordion';
  other.dataset.group = 'other';
  other.dataset.wfGroup = 'other';
  other.open = false;
  const otherSummary = document.createElement('summary');
  otherSummary.textContent = t('wf.other');
  const otherBody = document.createElement('div');
  otherBody.className = 'kr31-body';
  other.append(otherSummary, otherBody);
  wrapper.append(other);

  for (const section of sections) {
    // UX-03: ruter primært på eksplisitt `data-wf-group`; tittel-regex er bare reserve for uannoterte seksjoner.
    const explicit = section.dataset.wfGroup as GroupId | 'other' | undefined;
    const id = explicit && (explicit === 'other' || bins.has(explicit))
      ? explicit
      : routeWorkflowSection(section.querySelector('h3')?.textContent?.trim() ?? '');
    section.dataset.wfRouted = explicit && id === explicit ? 'dataset' : 'title';
    if (id !== 'other') bins.get(id)!.append(section);
    else otherBody.append(section);
  }
  for (const [id, d] of details) {
    if (!bins.get(id)?.childElementCount) d.hidden = true;
  }
  if (!otherBody.childElementCount) other.hidden = true;

  // Enkel / Avansert-bryter øverst i redigeringspanelet.
  let mode: 'simple' | 'advanced' = 'simple';
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'simple' || saved === 'advanced') mode = saved;
  } catch { /* optional preference */ }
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
    for (const [id, d] of details) {
      const hasContent = Boolean(bins.get(id)?.childElementCount);
      d.hidden = !hasContent || (mode === 'simple' && !SIMPLE_GROUPS.has(id));
    }
    other.hidden = !otherBody.childElementCount || mode === 'simple';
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

  // Insert at original position, before action buttons, preserving all handlers.
  container.prepend(modeBar, wrapper);
  return {
    mode: () => mode,
    setHiddenEdits(count: number): void {
      const next = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
      if (next === hiddenEdits) return;
      hiddenEdits = next;
      renderHiddenBadge();
    },
    syncHiddenEdits(settings: Readonly<DevelopSettings>): number {
      const n = hiddenEditCategories(settings).length;
      this.setHiddenEdits(n);
      return mode === 'simple' ? n : 0;
    },
  };
}
