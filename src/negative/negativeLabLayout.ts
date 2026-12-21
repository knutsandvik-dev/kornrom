/** v4.6A: Non-destructive, compact grouping of existing negative editor controls. */
import './negativeLabLayout.css';

export function installNegativeLabLayout(dialog: HTMLDialogElement, sections: {
  presets?: HTMLElement;
  controls: HTMLElement; rgb: HTMLElement; geometry: HTMLElement;
  crop: HTMLElement; heal?: HTMLElement; history?: HTMLElement; actions: HTMLElement; image: HTMLElement;
  advanced?: HTMLElement[];
}): void {
  dialog.classList.add('kr-negative-lab');
  const key = 'kornrom.negativeLab.open.v2';
  let saved: Record<string, boolean> = {};
  try { saved = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, boolean>; } catch { /* defaults */ }

  // Enkel 3-stegs oversikt øverst i Negativlab.
  const steps = document.createElement('div');
  steps.className = 'kr-neg-steps';
  steps.setAttribute('aria-label', 'Arbeidsflyt for negativkonvertering');
  const labels = ['Filmbase', 'Utsnitt', 'Lys og farge'];
  labels.forEach((label, idx) => {
    const item = document.createElement('span');
    item.className = 'kr-neg-step';
    const num = document.createElement('span');
    num.className = 'kr-neg-step-num';
    num.textContent = String(idx + 1);
    item.append(num, document.createTextNode(label));
    steps.append(item);
    if (idx < labels.length - 1) {
      const arrow = document.createElement('span');
      arrow.className = 'kr-neg-step-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      steps.append(arrow);
    }
  });
  sections.image.parentElement?.insertBefore(steps, sections.image);

  const sidebar = document.createElement('aside'); sidebar.className = 'kr-negative-lab-tools';
  sidebar.setAttribute('aria-label', 'Negativverktøy');
  const group = (id: string, title: string, open: boolean, nodes: HTMLElement[]) => {
    const details = document.createElement('details');
    details.open = typeof saved[id] === 'boolean' ? saved[id] : open;
    details.className = 'kr-negative-lab-group';
    const summary = document.createElement('summary'); summary.textContent = title;
    details.append(summary, ...nodes);
    let ready = false;
    queueMicrotask(() => { ready = true; });
    details.addEventListener('toggle', () => {
      if (!ready) return;
      saved[id] = details.open;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* optional persistence */ }
    });
    sidebar.append(details);
  };
  if (sections.presets) {
    group('presets', 'Filmtype og presets', true, [sections.presets]);
  }
  group('color', 'Lys og farge', true, [sections.controls, sections.rgb]);
  group('geometry', 'Rotasjon og speiling', true, [sections.geometry]);
  group('crop', 'Beskjæring', true, [sections.crop]);
  if (sections.heal) {
    group('heal', 'Støv og flekkfjerning', false, [sections.heal]);
  }
  if (sections.history) {
    group('history', 'Historikk', false, [sections.history]);
  }
  if (sections.advanced && sections.advanced.length > 0) {
    const advBox = document.createElement('div');
    advBox.className = 'kr-neg-advanced';
    advBox.append(...sections.advanced);
    group('advanced', 'Avansert / Diagnose', false, [advBox]);
  }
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
  moreToggle.textContent = 'Flere valg ▾';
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
  toolbarLabel.textContent = 'Negativlab';
  leftGroup.append(toolbarLabel);

  const classifyButton = (btn: HTMLButtonElement): 'left' | 'right' | 'more' => {
    const t = (btn.textContent ?? '').trim().toLowerCase();
    if (t === 'eksporter png') {
      btn.classList.add('is-primary');
      return 'right';
    }
    if (t === 'lukk' || t === 'lagre kopi i bibliotek' || t === 'åpne i rediger') return 'right';
    if (
      t.startsWith('mål filmbase') ||
      t.startsWith('avbryt måling') ||
      t.startsWith('vis positiv') ||
      t.startsWith('vis originalnegativ') ||
      t.startsWith('smart konvertering')
    ) {
      return 'left';
    }
    return 'more';
  };

  const arrangeActions = (): void => {
    const nodes = Array.from(sections.actions.children).filter(
      (n) => n !== leftGroup && n !== rightGroup && n !== moreWrap,
    );
    if (nodes.length === 0) return;
    let statusOut: Element | null = null;
    const leftBtns: HTMLButtonElement[] = [];
    const rightBtns: HTMLButtonElement[] = [];
    for (const node of nodes) {
      if (node instanceof HTMLOutputElement) {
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
    // Stabil rekkefølge til høyre: status · Lagre kopi i bibliotek · Eksporter PNG · Lukk
    if (statusOut) rightGroup.append(statusOut);
    rightBtns.sort((a, b) => {
      const rank = (btn: HTMLButtonElement) => {
        const t = (btn.textContent ?? '').toLowerCase();
        if (t.includes('lagre kopi')) return 0;
        if (t.includes('eksporter png')) return 1;
        return 2;
      };
      return rank(a) - rank(b);
    });
    for (const b of rightBtns) rightGroup.append(b);
    if (!sections.actions.contains(leftGroup)) sections.actions.append(leftGroup, rightGroup);
  };

  arrangeActions();
  // Fanger opp knapper som legges til rett etter installNegativeLabLayout (f.eks. filmrull-filmbase / standardvisning).
  const mo = new MutationObserver(() => {
    const hasLoose = Array.from(sections.actions.children).some(
      (n) => n !== leftGroup && n !== rightGroup,
    );
    if (hasLoose) arrangeActions();
  });
  mo.observe(sections.actions, { childList: true });
  dialog.addEventListener('close', () => mo.disconnect(), { once: true });
}
