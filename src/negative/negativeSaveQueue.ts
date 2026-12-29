// Bakgrunnskø for «Lagre kopi i bibliotek» slik at brukeren kan bla videre umiddelbart
// mens fulloppløsningsrendering, PNG-koding, lagring og katalogregistrering kjører i bakgrunnen.
import './negativeSaveQueue.css';
import { t } from '../i18n';

export type SaveProgressFn = (pct: number, label: string) => void;

interface SaveJob {
  fileName: string;
  run: (onProgress: SaveProgressFn) => Promise<void>;
}

const queue: SaveJob[] = [];
let running = false;
let completedCount = 0;
let failedCount = 0;
let lastError = '';
let activePct = 0;
let activeLabel = '';
let activeName = '';
let hideTimer = 0;

let rootEl: HTMLDivElement | null = null;
let titleEl: HTMLSpanElement | null = null;
let countEl: HTMLSpanElement | null = null;
let detailEl: HTMLParagraphElement | null = null;
let barEl: HTMLProgressElement | null = null;

function ensureUi(): void {
  if (rootEl) return;
  rootEl = document.createElement('div');
  rootEl.className = 'kr-save-queue';
  rootEl.setAttribute('role', 'status');
  rootEl.setAttribute('aria-live', 'polite');
  rootEl.hidden = true;

  const head = document.createElement('div');
  head.className = 'kr-sq-head';
  titleEl = document.createElement('span');
  titleEl.className = 'kr-sq-title';
  countEl = document.createElement('span');
  countEl.className = 'kr-sq-count';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kr-sq-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', t('neg.saveQ.close'));
  closeBtn.addEventListener('click', () => {
    window.clearTimeout(hideTimer);
    if (rootEl) rootEl.hidden = true;
    if (!running && queue.length === 0) {
      completedCount = 0;
      failedCount = 0;
      lastError = '';
    }
  });
  head.append(titleEl, countEl, closeBtn);

  detailEl = document.createElement('p');
  detailEl.className = 'kr-sq-detail';
  barEl = document.createElement('progress');
  barEl.className = 'kr-sq-bar';
  barEl.max = 100;
  barEl.value = 0;

  rootEl.append(head, detailEl, barEl);
  document.body.append(rootEl);
}

function renderUi(): void {
  ensureUi();
  if (!rootEl || !titleEl || !countEl || !detailEl || !barEl) return;
  const total = completedCount + failedCount + (running ? 1 : 0) + queue.length;
  const done = completedCount + failedCount;
  rootEl.hidden = false;
  rootEl.classList.toggle('is-error', !running && queue.length === 0 && failedCount > 0);
  rootEl.classList.toggle('is-done', !running && queue.length === 0 && failedCount === 0 && completedCount > 0);
  if (running || queue.length > 0) {
    titleEl.textContent = t('neg.saveQ.title');
    countEl.textContent = `${Math.min(done + 1, total)}/${total}`;
    const overall = total > 0 ? Math.min(100, Math.round(((done + activePct / 100) / total) * 100)) : activePct;
    barEl.value = overall;
    detailEl.textContent = `${activeName} · ${activeLabel} (${Math.round(activePct)} %)`;
  } else if (failedCount > 0) {
    titleEl.textContent = t('neg.saveQ.failed', { n: failedCount });
    countEl.textContent = `${completedCount}/${total}`;
    barEl.value = 100;
    detailEl.textContent = lastError;
  } else {
    titleEl.textContent = completedCount === 1
      ? t('neg.saveQ.done')
      : t('neg.saveQ.doneMany', { n: completedCount });
    countEl.textContent = `${completedCount}/${completedCount}`;
    barEl.value = 100;
    detailEl.textContent = activeName;
  }
}

async function pump(): Promise<void> {
  if (running) return;
  const next = queue.shift();
  if (!next) {
    renderUi();
    window.clearTimeout(hideTimer);
    if (failedCount === 0) {
      hideTimer = window.setTimeout(() => {
        if (!running && queue.length === 0 && rootEl) {
          rootEl.hidden = true;
          completedCount = 0;
          failedCount = 0;
          lastError = '';
        }
      }, 4200);
    }
    return;
  }
  window.clearTimeout(hideTimer);
  running = true;
  activeName = next.fileName;
  activePct = 5;
  activeLabel = t('neg.saveQ.loading');
  renderUi();
  try {
    await next.run((pct, label) => {
      activePct = Math.max(0, Math.min(100, pct));
      activeLabel = label;
      renderUi();
    });
    completedCount++;
    activePct = 100;
  } catch (err) {
    failedCount++;
    lastError = `${next.fileName}: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    running = false;
    void pump();
  }
}

export function enqueueNegativeSave(
  fileName: string,
  run: (onProgress: SaveProgressFn) => Promise<void>,
): number {
  if (!running && queue.length === 0) {
    completedCount = 0;
    failedCount = 0;
    lastError = '';
  }
  queue.push({ fileName, run });
  renderUi();
  void pump();
  return queue.length + (running ? 1 : 0);
}
