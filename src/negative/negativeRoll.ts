import './negativeRoll.css';
export interface RollPhoto { id: number; fileName: string; thumb: string; }
let roll: RollPhoto[] = [];
export function setNegativeRoll(files: RollPhoto[]): void {
  roll = files.filter(f => /\.(arw|cr2|cr3|raf|dng)$/i.test(f.fileName));
}
export function installNegativeRoll(dialog: HTMLDialogElement, activeId?: number): void {
  if (activeId === undefined || roll.length < 2) return;
  const index = roll.findIndex(f => f.id === activeId);
  if (index < 0) return;
  const bar = document.createElement('nav'); bar.className = 'kr-neg-roll';
  bar.setAttribute('aria-label', 'Filmrull');
  const top = document.createElement('div'); top.className = 'kr-neg-roll-top';
  const prev = document.createElement('button'); prev.type = 'button'; prev.textContent = '← Forrige';
  const next = document.createElement('button'); next.type = 'button'; next.textContent = 'Neste →';
  const count = document.createElement('output'); count.textContent = `${index + 1} av ${roll.length} negativer`;
  prev.disabled = index === 0; next.disabled = index === roll.length - 1;
  top.append(prev, count, next);
  const strip = document.createElement('div'); strip.className = 'kr-neg-roll-strip';
  const choose = (i: number): void => {
    if (i < 0 || i >= roll.length || i === index) return;
    // Until v4.6C-2 can await a confirmed sidecar write, require explicit approval.
    if (!window.confirm('Bytte negativ? Vent til «Sidecar: lagret» vises. Ulagrede endringer kan gå tapt.')) return;
    dialog.close();
    window.dispatchEvent(new CustomEvent('kornrom:negative-roll-open', { detail: { id: roll[i].id } }));
  };
  prev.addEventListener('click', () => choose(index - 1));
  next.addEventListener('click', () => choose(index + 1));
  for (let i = Math.max(0,index - 20); i < Math.min(roll.length,index + 21); i++) {
    const f = roll[i];
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'kr-neg-roll-item'; b.title = f.fileName;
    b.setAttribute('aria-label', f.fileName);
    if (i === index) { b.classList.add('active'); b.setAttribute('aria-current','true'); }
    const image = document.createElement('img'); image.src = f.thumb; image.alt = ''; image.loading = 'lazy';
    const label = document.createElement('span'); label.textContent = f.fileName;
    b.append(image,label); b.addEventListener('click', () => choose(i)); strip.append(b);
    if (i === index) requestAnimationFrame(() => b.scrollIntoView({block:'nearest',inline:'center'}));
  }
  bar.append(top,strip);
  dialog.append(bar);
}
