/** v4.6A: Non-destructive, compact grouping of existing negative editor controls. */
import './negativeLabLayout.css';
import { t } from '../i18n';
import { createHelpBadge } from '../ui/helpDialog';

export type NegativeActionSlot = 'left' | 'right' | 'more';

/** UX-03: canonical slot per `data-neg-action` (used when a button has an action but no explicit `data-neg-slot`). */
export const NEG_ACTION_SLOTS: Readonly<Record<string, NegativeActionSlot>> = Object.freeze({
  measureBase: 'left',
  smartConvert: 'left',
  toggleView: 'left',
  openTestSamples: 'left',
  exportPng: 'right',
  saveCopy: 'right',
  openInEditor: 'right',
  close: 'right',
  exportPair: 'more',
  openDemo: 'more',
  openTestSamplesMenu: 'more',
  convertPos: 'more',
  copyAll: 'more',
  copyBaseRoll: 'more',
  resetAll: 'more',
  resetAdjustments: 'more',
  undoReset: 'more',
  defaultView: 'more',
});

/** Stable right-side order (unchanged from v4.6A): Lagre kopi i bibliotek · Eksporter PNG · Åpne i Rediger · Lukk. */
const RIGHT_RANK: Readonly<Record<string, number>> = Object.freeze({ saveCopy: 0, exportPng: 1, openInEditor: 2, close: 3 });

/**
 * UX-03: Classifies a Negative Lab action button. Routes primarily by `data-neg-slot`, then by
 * `data-neg-action`; only unannotated nodes fall back to (translated) label matching.
 */
export function classifyNegativeActionButton(btn: HTMLButtonElement): NegativeActionSlot {
  const explicitSlot = btn.dataset.negSlot;
  const action = btn.dataset.negAction;
  if (action === 'exportPng') btn.classList.add('is-primary');
  if (explicitSlot === 'left' || explicitSlot === 'right' || explicitSlot === 'more') return explicitSlot;
  if (action && NEG_ACTION_SLOTS[action]) return NEG_ACTION_SLOTS[action]!;
  if (action) return 'more';
  // Safe fallback for unannotated buttons (legacy / third-party additions).
  const txt = (btn.textContent ?? '').trim().toLowerCase();
  const is = (key: Parameters<typeof t>[0]) => txt === t(key).trim().toLowerCase();
  const starts = (key: Parameters<typeof t>[0]) => txt.startsWith(t(key).trim().toLowerCase());
  if (is('neg.exportPng') || txt === 'eksporter png' || txt === 'export png') {
    btn.classList.add('is-primary');
    return 'right';
  }
  if (
    is('neg.close') || txt === 'lukk' || txt === 'close' ||
    is('neg.saveCopy') || txt === 'lagre kopi i bibliotek' || txt === 'save copy to library' ||
    is('neg.openInEditor') || txt === 'åpne i rediger' || txt === 'open in develop'
  ) return 'right';
  if (
    starts('neg.measureBase') || txt.startsWith('mål filmbase') || txt.startsWith('sample film base') ||
    starts('neg.measureCancel') || txt.startsWith('avbryt måling') || txt.startsWith('cancel sampling') ||
    starts('neg.viewPos') || txt.startsWith('vis positiv') || txt.startsWith('show positive') ||
    starts('neg.viewOrig') || txt.startsWith('vis originalnegativ') || txt.startsWith('show original negative') ||
    starts('neg.smartConvert') || txt.startsWith('smart konvertering') || txt.startsWith('smart convert')
  ) {
    return 'left';
  }
  return 'more';
}

/** Rank used to keep a stable order in the right action group (dataset first, label fallback). */
export function rankNegativeRightAction(btn: HTMLButtonElement): number {
  const act = btn.dataset.negAction;
  if (act && act in RIGHT_RANK) return RIGHT_RANK[act]!;
  const txt = (btn.textContent ?? '').toLowerCase();
  if (txt.includes('lagre kopi') || txt.includes('save copy')) return 0;
  if (txt.includes('eksporter png') || txt.includes('export png')) return 1;
  if (txt.includes('rediger') || txt.includes('develop')) return 2;
  return 3;
}

export interface NegativeLabLayoutHandle {
  setStepBadge: (stepId: string, count: number, title?: string) => void;
  openStep: (stepId: string) => void;
}

export function installNegativeLabLayout(dialog: HTMLDialogElement, sections: {
  filmTypeBar?: HTMLElement;
  baseStatus?: HTMLElement;
  presets?: HTMLElement;
  controls: HTMLElement; rgb: HTMLElement; geometry: HTMLElement;
  crop: HTMLElement; advColor?: HTMLElement; advBoxes?: HTMLElement[];
  heal?: HTMLElement; history?: HTMLElement; actions: HTMLElement; image: HTMLElement;
  advanced?: HTMLElement[];
  onStepChange?: (stepId: string) => void;
}): NegativeLabLayoutHandle {
  dialog.classList.add('kr-negative-lab');
  const key = 'kornrom.negativeLab.open.v4';
  let saved: Record<string, boolean> = {};
  try { saved = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, boolean>; } catch { /* defaults */ }

  // Klikkbar, guidet steglinje som matcher rekkefølgen i sidepanelet 1:1.
  const steps = document.createElement('div');
  steps.className = 'kr-neg-steps';
  steps.setAttribute('aria-label', t('nlab.stepsAria'));

  const sidebar = document.createElement('aside'); sidebar.className = 'kr-negative-lab-tools';
  sidebar.setAttribute('aria-label', t('nlab.toolsAria'));
  if (sections.filmTypeBar) {
    sidebar.append(sections.filmTypeBar);
  }
  const groupMap = new Map<string, HTMLDetailsElement>();
  const groupBadges = new Map<string, { summary: HTMLElement; badge: HTMLSpanElement; title: string }>();
  const pillBadges = new Map<string, { btn: HTMLButtonElement; badge: HTMLSpanElement; label: string }>();
  const stepBtns: Array<{ id: string; btn: HTMLButtonElement }> = [];

  const visited = new Set<string>(['base']);
  const setActiveStep = (id: string): void => {
    visited.add(id);
    const activeIdx = stepBtns.findIndex((x) => x.id === id);
    for (let i = 0; i < stepBtns.length; i++) {
      const s = stepBtns[i]!;
      const numEl = s.btn.querySelector('.kr-neg-step-num');
      if (s.id === id) {
        s.btn.setAttribute('aria-current', 'step');
        s.btn.classList.remove('is-done');
        if (numEl) numEl.textContent = String(i + 1);
      } else {
        s.btn.removeAttribute('aria-current');
        const done = activeIdx > i && visited.has(s.id);
        s.btn.classList.toggle('is-done', done);
        if (numEl) numEl.textContent = done ? '✓' : String(i + 1);
      }
    }
  };

  const group = (id: string, title: string, open: boolean, nodes: HTMLElement[]) => {
    const details = document.createElement('details');
    details.open = typeof saved[id] === 'boolean' ? saved[id] : open;
    details.className = 'kr-negative-lab-group';
    details.dataset.stepGroup = id;
    const summary = document.createElement('summary');
    const sumTitle = document.createElement('span');
    sumTitle.className = 'kr-neg-summary-title';
    sumTitle.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
    const sumBadge = document.createElement('span');
    sumBadge.className = 'kr-wf-hidden-badge';
    sumBadge.dataset.stepBadge = id;
    sumBadge.setAttribute('aria-hidden', 'true');
    sumBadge.hidden = true;
    sumTitle.append(document.createTextNode(title), sumBadge);
    summary.append(sumTitle);
    details.append(summary, ...nodes);
    groupBadges.set(id, { summary, badge: sumBadge, title });
    let ready = false;
    queueMicrotask(() => { ready = true; });
    details.addEventListener('toggle', () => {
      if (!ready) return;
      saved[id] = details.open;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* optional persistence */ }
      if (details.open) {
        setActiveStep(id);
        sections.onStepChange?.(id);
      }
    });
    sidebar.append(details);
    groupMap.set(id, details);
    return details;
  };

  // Inline steg 1-snarveier øverst i sidepanelet (delegerer direkte til eksisterende knapper i bunnlinjen).
  const step1Quick = document.createElement('div');
  step1Quick.className = 'kr-neg-step1-quick';
  const proxySampleBtn = document.createElement('button');
  proxySampleBtn.type = 'button';
  proxySampleBtn.className = 'is-primary';
  proxySampleBtn.textContent = t('neg.measureBase');
  const proxySmartBtn = document.createElement('button');
  proxySmartBtn.type = 'button';
  proxySmartBtn.textContent = t('neg.smartConvert');
  step1Quick.append(proxySampleBtn, proxySmartBtn);

  // 1. Mål filmbase
  const step1Nodes = sections.baseStatus ? [step1Quick, sections.baseStatus] : [step1Quick];
  group('base', `1. ${t('nlab.step1')}`, true, step1Nodes);

  // 2. Rotasjon og utsnitt
  group('crop', `2. ${t('nlab.step2')} · ${t('nlab.group.geometry')}`, true, [sections.geometry, sections.crop]);

  // 3. Velg filmtype (UltraMax 400 + automatisk forslag fra filmrull/tag + filmkantlesing)
  if (sections.presets) {
    group('film', `3. ${t('nlab.group.film')}`, true, [sections.presets]);
  }

  // 4. Finjuster lys og farge (RGB/balanse/fargepipette ligger nå samlet i nedtrekksmeny inne i controls)
  group('color', `4. ${t('nlab.group.color')}`, false, [sections.controls]);

  // 5. Avanserte fargevalg + fysikk-/referansekalibrering
  const advNodes = [
    ...(sections.advColor ? [sections.advColor] : []),
    ...(sections.advBoxes ?? []),
  ];
  if (advNodes.length > 0) {
    group('advColor', `5. ${t('nlab.group.advColor')}`, false, advNodes);
  }

  // 6. Støv og flekkfjerning
  if (sections.heal) {
    group('heal', `6. ${t('nlab.group.heal')}`, false, [sections.heal]);
  }
  if (sections.history) {
    group('history', t('nlab.group.history'), false, [sections.history]);
  }
  if (sections.advanced && sections.advanced.length > 0) {
    const advBox = document.createElement('div');
    advBox.className = 'kr-neg-advanced';
    advBox.append(...sections.advanced);
    group('advanced', t('nlab.group.advanced'), false, [advBox]);
  }

  const openStep = (stepId: string): void => {
    const target = groupMap.get(stepId);
    if (!target) return;
    target.open = true;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    setActiveStep(stepId);
    sections.onStepChange?.(stepId);
  };

  // Bygg klikkbar steglinje øverst (matcher sidepanelet 1:1)
  const stepDefs: Array<{ id: string; label: string }> = [
    { id: 'base', label: t('nlab.step1') },
    { id: 'crop', label: t('nlab.step2') },
  ];
  if (sections.presets) stepDefs.push({ id: 'film', label: t('nlab.group.film') });
  stepDefs.push({ id: 'color', label: t('nlab.group.color') });
  if (advNodes.length > 0) stepDefs.push({ id: 'advColor', label: t('nlab.stepAdv') });
  if (sections.heal) stepDefs.push({ id: 'heal', label: t('nlab.group.heal') });
  stepDefs.forEach((def, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kr-neg-step';
    if (idx === 0) btn.setAttribute('aria-current', 'step');
    const num = document.createElement('span');
    num.className = 'kr-neg-step-num';
    num.textContent = String(idx + 1);
    const stepBadge = document.createElement('span');
    stepBadge.className = 'kr-wf-hidden-badge';
    stepBadge.dataset.stepPillBadge = def.id;
    stepBadge.setAttribute('aria-hidden', 'true');
    stepBadge.hidden = true;
    btn.append(num, document.createTextNode(def.label), stepBadge);
    pillBadges.set(def.id, { btn, badge: stepBadge, label: def.label });
    btn.addEventListener('click', () => { openStep(def.id); });
    steps.append(btn);
    stepBtns.push({ id: def.id, btn });
    if (idx < stepDefs.length - 1) {
      const arrow = document.createElement('span');
      arrow.className = 'kr-neg-step-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      steps.append(arrow);
    }
  });
  const negHelpBtn = createHelpBadge('negative');
  negHelpBtn.style.marginLeft = 'auto';
  steps.append(negHelpBtn);
  sections.image.parentElement?.insertBefore(steps, sections.image);
  const main = document.createElement('div'); main.className = 'kr-negative-lab-main';
  const work = document.createElement('div'); work.className = 'kr-negative-lab-work';
  sections.image.parentElement?.insertBefore(main, sections.image);
  work.append(sections.image);
  main.append(sidebar, work);
  sections.actions.classList.add('kr-negative-lab-actions');

  // Ryddig bunnlinje: kun viktigste knapper på én linje, sekundære i «Flere valg ▾».
  const moreWrap = document.createElement('div');
  moreWrap.className = 'kr-neg-more';
  const moreToggle = document.createElement('button');
  moreToggle.type = 'button';
  moreToggle.className = 'kr-neg-more-toggle';
  moreToggle.textContent = t('nlab.more');
  moreToggle.setAttribute('aria-haspopup', 'menu');
  moreToggle.setAttribute('aria-expanded', 'false');
  const moreMenu = document.createElement('div');
  moreMenu.className = 'kr-neg-more-menu';
  moreMenu.setAttribute('role', 'menu');
  moreMenu.hidden = true;
  moreWrap.append(moreToggle, moreMenu);

  const setMoreOpen = (open: boolean): void => {
    moreMenu.hidden = !open;
    moreToggle.setAttribute('aria-expanded', String(open));
  };
  moreToggle.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setMoreOpen(moreMenu.hidden);
  });
  moreMenu.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('button')) setMoreOpen(false);
  });
  document.addEventListener('click', (ev) => {
    if (!moreMenu.hidden && !moreWrap.contains(ev.target as Node)) setMoreOpen(false);
  });
  dialog.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !moreMenu.hidden) {
      ev.preventDefault();
      ev.stopPropagation();
      setMoreOpen(false);
      moreToggle.focus();
    }
  });

  const leftGroup = document.createElement('div');
  leftGroup.className = 'kr-neg-actions-left';
  const rightGroup = document.createElement('div');
  rightGroup.className = 'kr-neg-actions-right';
  const toolbarLabel = document.createElement('span');
  toolbarLabel.className = 'kr-negative-lab-actions-label';
  toolbarLabel.textContent = t('mode.negative');
  leftGroup.append(toolbarLabel);

  const classifyButton = classifyNegativeActionButton;

  const arrangeActions = (): void => {
    const nodes = Array.from(sections.actions.children).filter(
      (n) => n !== leftGroup && n !== rightGroup && n !== moreWrap,
    );
    if (nodes.length === 0) return;
    let statusOut: Element | null = null;
    const leftBtns: HTMLButtonElement[] = [];
    const rightBtns: HTMLButtonElement[] = [];
    for (const node of nodes) {
      if (node instanceof HTMLOutputElement || (node instanceof HTMLElement && node.dataset.negSlot === 'status')) {
        statusOut = node;
      } else if (node instanceof HTMLButtonElement) {
        const slot = classifyButton(node);
        if (slot === 'left') leftBtns.push(node);
        else if (slot === 'right') rightBtns.push(node);
        else moreMenu.append(node);
      }
    }
    for (const b of leftBtns) leftGroup.append(b);
    if (!leftGroup.contains(moreWrap)) leftGroup.append(moreWrap);
    // Stabil rekkefølge til høyre: status · Lagre kopi i bibliotek · Eksporter PNG · Åpne i Rediger · Lukk
    if (statusOut) rightGroup.append(statusOut);
    rightBtns.sort((a, b) => rankNegativeRightAction(a) - rankNegativeRightAction(b));
    for (const b of rightBtns) rightGroup.append(b);
    if (!sections.actions.contains(leftGroup)) sections.actions.append(leftGroup, rightGroup);
  };

  // Synkroniser inline steg 1-snarveier med de ekte knappene i bunnlinjen.
  const findActionBtn = (actions: string[], keys: Array<Parameters<typeof t>[0]>, fallbacks: string[]): HTMLButtonElement | null => {
    const btns = Array.from(leftGroup.querySelectorAll<HTMLButtonElement>('button'));
    for (const b of btns) {
      if (b.dataset.negAction && actions.includes(b.dataset.negAction)) return b;
    }
    for (const b of btns) {
      if (b.dataset.negAction) continue; // annotated buttons never fall back to label matching
      const txt = (b.textContent ?? '').trim().toLowerCase();
      if (keys.some((k) => txt.startsWith(t(k).trim().toLowerCase())) || fallbacks.some((f) => txt.startsWith(f))) {
        return b;
      }
    }
    return null;
  };
  let boundSample: HTMLButtonElement | null = null;
  let boundSmart: HTMLButtonElement | null = null;
  const syncStep1Proxies = (): void => {
    boundSample = findActionBtn(['measureBase'], ['neg.measureBase', 'neg.measureCancel'], ['mål filmbase', 'avbryt måling', 'sample film base', 'cancel sampling']);
    boundSmart = findActionBtn(['smartConvert'], ['neg.smartConvert'], ['smart konvertering', 'smart convert']);
    proxySampleBtn.hidden = !boundSample;
    proxySmartBtn.hidden = !boundSmart;
    if (boundSample) {
      proxySampleBtn.textContent = boundSample.textContent || t('neg.measureBase');
      proxySampleBtn.disabled = boundSample.disabled;
      proxySampleBtn.title = boundSample.title;
      const ap = boundSample.getAttribute('aria-pressed');
      if (ap !== null) proxySampleBtn.setAttribute('aria-pressed', ap);
      else proxySampleBtn.removeAttribute('aria-pressed');
      proxySampleBtn.classList.toggle('active', boundSample.classList.contains('active'));
      boundSample.hidden = true; // unngå duplisert knapp i bunnlinjen
    }
    if (boundSmart) {
      proxySmartBtn.textContent = boundSmart.textContent || t('neg.smartConvert');
      proxySmartBtn.disabled = boundSmart.disabled;
      proxySmartBtn.title = boundSmart.title;
      const ap = boundSmart.getAttribute('aria-pressed');
      if (ap !== null) proxySmartBtn.setAttribute('aria-pressed', ap);
      else proxySmartBtn.removeAttribute('aria-pressed');
      proxySmartBtn.classList.toggle('active', boundSmart.classList.contains('active'));
      boundSmart.hidden = true; // unngå duplisert knapp i bunnlinjen
    }
    step1Quick.hidden = proxySampleBtn.hidden && proxySmartBtn.hidden;
  };
  proxySampleBtn.addEventListener('click', () => { boundSample?.click(); queueMicrotask(syncStep1Proxies); });
  proxySmartBtn.addEventListener('click', () => { boundSmart?.click(); queueMicrotask(syncStep1Proxies); });

  arrangeActions();
  syncStep1Proxies();
  // Fanger opp knapper som legges til rett etter installNegativeLabLayout (f.eks. filmrull-filmbase / standardvisning).
  const mo = new MutationObserver(() => {
    const hasLoose = Array.from(sections.actions.children).some(
      (n) => n !== leftGroup && n !== rightGroup,
    );
    if (hasLoose) arrangeActions();
    syncStep1Proxies();
  });
  mo.observe(sections.actions, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
  dialog.addEventListener('close', () => mo.disconnect(), { once: true });

  const setStepBadge = (stepId: string, count: number, badgeTitle?: string): void => {
    const show = Number.isFinite(count) && count > 0;
    const txt = show ? String(Math.round(count)) : '';
    const gb = groupBadges.get(stepId);
    if (gb) {
      gb.badge.hidden = !show;
      gb.badge.textContent = txt;
      if (show && badgeTitle) {
        gb.summary.title = badgeTitle;
        gb.summary.setAttribute('aria-label', `${gb.title} · ${badgeTitle}`);
      } else {
        gb.summary.removeAttribute('title');
        gb.summary.removeAttribute('aria-label');
      }
    }
    const pb = pillBadges.get(stepId);
    if (pb) {
      pb.badge.hidden = !show;
      pb.badge.textContent = txt;
      if (show && badgeTitle) {
        pb.btn.title = badgeTitle;
        pb.btn.setAttribute('aria-label', `${pb.label} · ${badgeTitle}`);
      } else {
        pb.btn.removeAttribute('title');
        pb.btn.removeAttribute('aria-label');
      }
    }
  };

  return { setStepBadge, openStep };
}
