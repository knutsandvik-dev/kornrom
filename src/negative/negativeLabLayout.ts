/** v4.6A: Non-destructive, compact grouping of existing negative editor controls. */
import './negativeLabLayout.css';

export function installNegativeLabLayout(dialog: HTMLDialogElement, sections: {
  presets?: HTMLElement;
  controls: HTMLElement; rgb: HTMLElement; geometry: HTMLElement;
  crop: HTMLElement; actions: HTMLElement; image: HTMLElement;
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
  const toolbarLabel = document.createElement('span');
  toolbarLabel.className = 'kr-negative-lab-actions-label';
  toolbarLabel.textContent = 'Negativlab';
  sections.actions.prepend(toolbarLabel);
}
