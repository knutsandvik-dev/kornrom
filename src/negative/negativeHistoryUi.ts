// UX-4.3: Klikkbar redigeringshistorikk-tidslinje for Negativlab.
import type { EditHistory } from '../develop/history';
import type { NegativeSettings } from './negativeBatch';

export function describeNegativeHistoryStep(before: NegativeSettings, after: NegativeSettings): string {
  const labels: string[] = [];
  if (JSON.stringify(before.filmBase) !== JSON.stringify(after.filmBase)) labels.push('Filmbase');
  if (before.exposure !== after.exposure) labels.push('Eksponering');
  if (before.gamma !== after.gamma) labels.push('Gamma');
  if (before.autoBalance !== after.autoBalance) labels.push('Fargebalanse');
  if (JSON.stringify(before.rgbMidtones) !== JSON.stringify(after.rgbMidtones)) labels.push('RGB-mellomtoner');
  if (before.colorMode !== after.colorMode) labels.push('Modus');
  if (JSON.stringify(before.crop) !== JSON.stringify(after.crop)) labels.push('Beskjæring');
  if (
    before.quarterTurns !== after.quarterTurns ||
    before.mirrorX !== after.mirrorX ||
    before.mirrorY !== after.mirrorY ||
    before.straighten !== after.straighten
  ) {
    labels.push('Geometri');
  }
  if (JSON.stringify(before.healSpots ?? []) !== JSON.stringify(after.healSpots ?? [])) labels.push('Støvfjerning');
  if (
    before.densityStrength !== after.densityStrength ||
    before.densityHighlights !== after.densityHighlights ||
    before.densityColor !== after.densityColor
  ) {
    labels.push('Tetthet / farge');
  }
  return labels.length > 0 ? labels.slice(0, 2).join(', ') + (labels.length > 2 ? ' …' : '') : 'Justering';
}

export function renderNegativeHistoryList(
  list: HTMLElement,
  history: EditHistory<NegativeSettings>,
  apply: (state: NegativeSettings) => void,
  onStatus: (text: string) => void,
): void {
  const { states, index } = history.snapshots();
  list.replaceChildren();
  if (states.length === 0) return;
  for (let i = 0; i < states.length; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kr-neg-history-step';
    btn.textContent = i === 0 ? 'Start / innlastet' : describeNegativeHistoryStep(states[i - 1]!, states[i]!);
    btn.setAttribute('aria-current', String(i === index));
    btn.disabled = i === index;
    btn.addEventListener('click', () => {
      history.flush();
      const cur = history.snapshots().index;
      const steps = Math.abs(i - cur);
      let target: NegativeSettings | null = null;
      for (let s = 0; s < steps; s++) {
        target = i < cur ? history.undo() : history.redo();
      }
      if (target) {
        apply(target);
        renderNegativeHistoryList(list, history, apply, onStatus);
        onStatus(`Hoppet til historikksteg: ${btn.textContent}.`);
      }
    });
    list.append(btn);
  }
}
