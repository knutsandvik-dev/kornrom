// Trinn 31: kompakt, sammenleggbar redigeringsflyt.
// Flytter eksisterende seksjoner i DOM. Ingen glidere eller lyttere opprettes på nytt.
import './workflowLayout.css';
import { persistCatalogSetting } from '../util/catalogSettings';
import { t } from '../i18n';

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

export function applyWorkflowLayout(container: HTMLElement): void {
  if (container.querySelector('.kr31-workflow')) return;
  const sections = Array.from(container.querySelectorAll<HTMLElement>(':scope > .develop-group'));
  if (!sections.length) return;
  const state = stored();
  const wrapper = document.createElement('div');
  wrapper.className = 'kr31-workflow';
  const bins = new Map<GroupId, HTMLDivElement>();
  const details = new Map<GroupId, HTMLDetailsElement>();
  for (const group of GROUPS) {
    const d = document.createElement('details');
    d.className = 'kr31-accordion';
    d.dataset.group = group.id;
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
  other.open = false;
  const otherSummary = document.createElement('summary');
  otherSummary.textContent = t('wf.other');
  const otherBody = document.createElement('div');
  otherBody.className = 'kr31-body';
  other.append(otherSummary, otherBody);
  wrapper.append(other);

  for (const section of sections) {
    const explicit = section.dataset.wfGroup as GroupId | 'other' | undefined;
    const title = section.querySelector('h3')?.textContent?.trim() ?? '';
    const id = explicit && (explicit === 'other' || bins.has(explicit))
      ? explicit
      : routeWorkflowSection(title);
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
  advBtn.textContent = t('wf.advanced');
  const applyMode = (next: 'simple' | 'advanced', save: boolean): void => {
    mode = next;
    simpleBtn.setAttribute('aria-pressed', String(mode === 'simple'));
    advBtn.setAttribute('aria-pressed', String(mode === 'advanced'));
    for (const [id, d] of details) {
      const hasContent = Boolean(bins.get(id)?.childElementCount);
      d.hidden = !hasContent || (mode === 'simple' && !SIMPLE_GROUPS.has(id));
    }
    other.hidden = !otherBody.childElementCount || mode === 'simple';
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
}
