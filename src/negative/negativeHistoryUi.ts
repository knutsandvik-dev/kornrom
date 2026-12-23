// UX-4.3: Klikkbar redigeringshistorikk-tidslinje for Negativlab.
import type { EditHistory } from '../develop/history';
import { t } from '../i18n';
import type { NegativeSettings } from './negativeBatch';

export function describeNegativeHistoryStep(before: NegativeSettings, after: NegativeSettings): string {
  const labels: string[] = [];
  if (JSON.stringify(before.filmBase) !== JSON.stringify(after.filmBase)) labels.push(t('nhist.base'));
  if (before.exposure !== after.exposure) labels.push(t('nhist.exposure'));
  if (before.gamma !== after.gamma) labels.push(t('nhist.gamma'));
  if (before.autoBalance !== after.autoBalance) labels.push(t('nhist.balance'));
  if (JSON.stringify(before.rgbMidtones) !== JSON.stringify(after.rgbMidtones)) labels.push(t('nhist.rgb'));
  if (before.colorMode !== after.colorMode) labels.push(t('nhist.mode'));
  if (JSON.stringify(before.crop) !== JSON.stringify(after.crop)) labels.push(t('nhist.crop'));
  if (
    before.quarterTurns !== after.quarterTurns ||
    before.mirrorX !== after.mirrorX ||
    before.mirrorY !== after.mirrorY ||
    before.straighten !== after.straighten
  ) {
    labels.push(t('nhist.geometry'));
  }
  if (JSON.stringify(before.healSpots ?? []) !== JSON.stringify(after.healSpots ?? [])) labels.push(t('nhist.heal'));
  if (
    before.densityStrength !== after.densityStrength ||
    before.densityHighlights !== after.densityHighlights ||
    before.densityColor !== after.densityColor
  ) {
    labels.push(t('nhist.density'));
  }
  return labels.length > 0 ? labels.slice(0, 2).join(', ') + (labels.length > 2 ? ' …' : '') : t('nhist.generic');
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
    btn.textContent = i === 0 ? t('nhist.start') : describeNegativeHistoryStep(states[i - 1]!, states[i]!);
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
        onStatus(t('nhist.jumped', { label: btn.textContent ?? '' }));
      }
    });
    list.append(btn);
  }
}
