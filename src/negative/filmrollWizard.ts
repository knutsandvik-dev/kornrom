// Veiviserdialog for kontrollert filmrullbehandling (ekstrahert fra main.ts).
import type { FileEntry } from '../api';
import { inspectNegativeFrames, type FilmrollAnalysis } from './negativeBatchAnalyse';
import { openNegativeConverterFromArw } from './negativeConverter';
import { getRollFilmBase } from './negativeRollFilmBase';

export interface FilmrollWizardOptions {
  selected: FileEntry[];
  rawRe: RegExp;
  onStatus: (text: string, isError?: boolean) => void;
  onPasteBase: () => void;
  onBatchExport: () => void;
}

export function openFilmrollWizard(opts: FilmrollWizardOptions): void {
  const selected = opts.selected.filter((f) => opts.rawRe.test(f.fileName));
  if (!selected.length) {
    opts.onStatus('Velg RAW-negativer i biblioteket først (Ctrl/Shift).', true);
    return;
  }
  if (selected.length > 100) {
    opts.onStatus('Maksimalt 100 bilder per filmrull.', true);
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Behandle filmrull');
  dialog.style.cssText = 'max-width:min(620px,94vw);max-height:85vh;overflow:auto;padding:22px';
  const title = document.createElement('h2');
  title.textContent = 'Behandle filmrull';
  const base = getRollFilmBase();
  const intro = document.createElement('p');
  intro.textContent = `${selected.length} RAW-bilder valgt. Filmbase: ${base ? base.join(' / ') : 'ikke målt eller kopiert'}.`;
  const list = document.createElement('ol');
  list.style.cssText = 'max-height:170px;overflow:auto;padding-left:25px';
  for (const f of selected) {
    const li = document.createElement('li');
    li.textContent = f.fileName;
    list.append(li);
  }
  const note = document.createElement('p');
  note.textContent = 'Dette er en veiviser. Automatisk oppretting og beskjæring utføres foreløpig per bilde i Negativlab. Sidecar-endringer krever egen bekreftelse.';
  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
  const action = (label: string, callback: () => void, disabled = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener('click', () => { dialog.close(); callback(); });
    controls.append(b);
  };
  action('Åpne første negativ', () => openNegativeConverterFromArw(selected[0]!.id, selected[0]!.fileName));
  action('Kopier filmbase til utvalget', opts.onPasteBase, !base);
  action('Analyser og godkjenn forslag', () => {
    void (async () => {
      const report = document.createElement('dialog');
      report.setAttribute('aria-label', 'Godkjenn forslag for filmrull');
      report.style.cssText = 'max-width:min(760px,95vw);max-height:85vh;overflow:auto;padding:20px';
      const heading = document.createElement('h2');
      heading.textContent = 'Godkjenn rammeforslag';
      const status = document.createElement('p');
      status.textContent = 'Analyserer...';
      status.setAttribute('aria-live', 'polite');
      const results = document.createElement('div');
      results.style.cssText = 'display:grid;gap:10px;max-height:48vh;overflow:auto';
      const summary = document.createElement('p');
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Lukk uten å lagre';
      close.addEventListener('click', () => report.close());
      report.addEventListener('close', () => report.remove());
      report.append(heading, status, results, summary, close);
      document.body.append(report);
      report.showModal();
      try {
        const analyses: FilmrollAnalysis[] = [];
        await inspectNegativeFrames(
          selected.map((f) => f.id),
          (done, total) => { status.textContent = `Analysert ${done} av ${total}`; },
          (r) => analyses.push(r),
        );
        const names = new Map(selected.map((f) => [f.id, f.fileName]));
        const checks: HTMLInputElement[] = [];
        for (const r of analyses) {
          const row = document.createElement('label');
          row.style.cssText = 'display:flex;align-items:flex-start;gap:12px;padding:8px;border:1px solid #8885;border-radius:6px';
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.disabled = !r.frame;
          check.checked = false;
          checks.push(check);
          const details = document.createElement('span');
          const f = r.frame;
          details.textContent = f
            ? `${names.get(r.id) ?? r.id}: vinkel ${f.angle.toFixed(1)}°, ramme x=${f.x}, y=${f.y}, ${f.w}×${f.h}, sikkerhet ${f.confidence.toFixed(2)} (${r.status})`
            : `${names.get(r.id) ?? r.id}: ${r.status}${r.error ? ': ' + r.error : ''}`;
          check.addEventListener('change', () => {
            summary.textContent = `${checks.filter((c) => c.checked).length} forslag markert. Dette er bare forhåndsgodkjenning; ingen bilder endres.`;
          });
          row.append(check, details);
          results.append(row);
        }
        status.textContent = `Analyse ferdig: ${analyses.length} bilder.`;
        summary.textContent = 'Merk av forslag du godkjenner. Dette er bare en forhåndsvisning; ingen beskjæring eller sidecar lagres i V1.';
      } catch (err) {
        status.textContent = `Analysen feilet: ${String(err)}`;
      }
    })();
  }, selected.length > 10);
  action('Eksporter konverterte TIFF', opts.onBatchExport);
  action('Avbryt', () => {});
  dialog.addEventListener('close', () => dialog.remove());
  dialog.append(title, intro, list, note, controls);
  document.body.append(dialog);
  dialog.showModal();
}
