import { invoke } from '@tauri-apps/api/core';
import { getLocale, t } from '../i18n';
import type { NegativeColorMode } from './negativeBatch';
import {
  BUNDLED_TEST_SAMPLES,
  resolveTestSampleColorMode,
  TEST_SAMPLE_CATEGORIES,
  type BundledTestSampleMeta,
  type TestSampleCategory,
} from './testSamplesCatalog';
import './testSamplesDialog.css';

export type OpenTestSampleCallback = (
  blob: Blob,
  fileName: string,
  recommendedMode: NegativeColorMode,
  meta: BundledTestSampleMeta,
) => void;

const catLabelKey = (cat: TestSampleCategory) => {
  switch (cat) {
    case 'negatives':
      return 'neg.samplesCatNeg';
    case 'positives':
      return 'neg.samplesCatPos';
    case 'paper_negatives':
      return 'neg.samplesCatPaper';
    case 'collodion':
      return 'neg.samplesCatCollodion';
  }
};

/**
 * Opens an interactive gallery picker of the 24 bundled license-verified analog test images
 * (6 negatives, 6 positives, 6 paper negatives, 6 collodion plates).
 */
export function openTestSamplesDialog(onSelect: OpenTestSampleCallback): void {
  const existing = document.getElementById('kr-test-samples-dialog') as HTMLDialogElement | null;
  if (existing) {
    if (existing.open) existing.close();
    existing.remove();
  }

  const dialog = document.createElement('dialog');
  dialog.id = 'kr-test-samples-dialog';
  dialog.className = 'kr-samples-dialog';

  const shell = document.createElement('div');
  shell.className = 'kr-samples-shell';

  const head = document.createElement('div');
  head.className = 'kr-samples-head';
  const titleWrap = document.createElement('div');
  const titleEl = document.createElement('h3');
  titleEl.textContent = t('neg.samplesTitle');
  const subEl = document.createElement('p');
  subEl.className = 'kr-samples-sub';
  subEl.textContent = t('neg.samplesSub');
  titleWrap.append(titleEl, subEl);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kr-neg-more-toggle';
  closeBtn.textContent = t('neg.close');
  closeBtn.addEventListener('click', () => dialog.close());
  head.append(titleWrap, closeBtn);

  const tabs = document.createElement('div');
  tabs.className = 'kr-samples-tabs';
  let activeFilter: 'all' | TestSampleCategory = 'all';

  const body = document.createElement('div');
  body.className = 'kr-samples-body';

  const createdUrls: string[] = [];
  const sampleBlobCache = new Map<string, Blob>();
  let listItems: BundledTestSampleMeta[] = [...BUNDLED_TEST_SAMPLES];
  let disposed = false;

  const loadSampleBlob = async (id: string): Promise<Blob> => {
    const cached = sampleBlobCache.get(id);
    if (cached) return cached;
    const raw = await invoke<ArrayBuffer>('load_bundled_test_sample', { id });
    const blob = new Blob([raw], { type: 'image/jpeg' });
    sampleBlobCache.set(id, blob);
    return blob;
  };

  const openItem = async (item: BundledTestSampleMeta, btn: HTMLButtonElement): Promise<void> => {
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = t('neg.samplesLoading');
    try {
      const blob = await loadSampleBlob(item.id);
      dialog.close();
      onSelect(blob, item.file, resolveTestSampleColorMode(item.recommendedMode), item);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = prev || t('neg.samplesOpenBtn');
      subEl.textContent = `${t('neg.samplesLoadErr')} (${String(err)})`;
    }
  };

  const loc = getLocale();

  const renderCards = (): void => {
    body.replaceChildren();
    const catsToShow: readonly TestSampleCategory[] =
      activeFilter === 'all' ? TEST_SAMPLE_CATEGORIES : [activeFilter];
    for (const cat of catsToShow) {
      const items = listItems.filter((x) => x.category === cat);
      if (items.length === 0) continue;
      const sec = document.createElement('section');
      const secH = document.createElement('h4');
      secH.className = 'kr-samples-sec-title';
      secH.textContent = t(catLabelKey(cat));
      const grid = document.createElement('div');
      grid.className = 'kr-samples-grid';

      for (const item of items) {
        const card = document.createElement('article');
        card.className = 'kr-sample-card';

        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'kr-sample-thumb-wrap';
        const img = document.createElement('img');
        img.alt = loc === 'en' ? item.titleEn : item.titleNb;
        img.loading = 'lazy';
        thumbWrap.append(img);

        const info = document.createElement('div');
        info.className = 'kr-sample-info';
        const title = document.createElement('div');
        title.className = 'kr-sample-title';
        title.textContent = loc === 'en' ? item.titleEn : item.titleNb;

        const meta = document.createElement('div');
        meta.className = 'kr-sample-meta';
        meta.textContent = `${t('neg.samplesCreditLbl')}: ${item.author}`;

        const badges = document.createElement('div');
        badges.className = 'kr-sample-badges';
        for (const txt of [item.process, item.license, `${item.width}×${item.height}`]) {
          const pill = document.createElement('span');
          pill.className = 'kr-sample-pill';
          pill.textContent = txt;
          badges.append(pill);
        }

        const actRow = document.createElement('div');
        actRow.className = 'kr-sample-actions';
        const srcLink = document.createElement('a');
        srcLink.className = 'kr-sample-source';
        srcLink.href = item.sourceUrl;
        srcLink.target = '_blank';
        srcLink.rel = 'noopener noreferrer';
        srcLink.textContent = t('neg.samplesSource');

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'is-primary';
        openBtn.textContent = t('neg.samplesOpenBtn');
        openBtn.addEventListener('click', () => { void openItem(item, openBtn); });
        thumbWrap.addEventListener('click', () => { void openItem(item, openBtn); });

        actRow.append(srcLink, openBtn);
        info.append(title, meta, badges, actRow);
        card.append(thumbWrap, info);
        grid.append(card);

        void loadSampleBlob(item.id)
          .then((blob) => {
            if (disposed) return;
            const url = URL.createObjectURL(blob);
            createdUrls.push(url);
            img.src = url;
          })
          .catch(() => {
            // Keep placeholder black frame when offline/mocked without Tauri IPC.
          });
      }

      sec.append(secH, grid);
      body.append(sec);
    }
  };

  const tabDefs: Array<{ id: 'all' | TestSampleCategory; label: string }> = [
    { id: 'all', label: t('neg.samplesCatAll') },
    ...TEST_SAMPLE_CATEGORIES.map((c) => ({ id: c, label: t(catLabelKey(c)) })),
  ];
  const tabBtns: Array<{ id: 'all' | TestSampleCategory; el: HTMLButtonElement }> = [];
  for (const def of tabDefs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kr-samples-tab';
    b.textContent = def.label;
    b.setAttribute('aria-pressed', String(def.id === activeFilter));
    b.addEventListener('click', () => {
      activeFilter = def.id;
      for (const tb of tabBtns) tb.el.setAttribute('aria-pressed', String(tb.id === activeFilter));
      renderCards();
    });
    tabBtns.push({ id: def.id, el: b });
    tabs.append(b);
  }

  shell.append(head, tabs, body);
  dialog.append(shell);
  document.body.append(dialog);

  dialog.addEventListener('close', () => {
    disposed = true;
    for (const u of createdUrls) URL.revokeObjectURL(u);
    createdUrls.length = 0;
    dialog.remove();
  }, { once: true });

  dialog.showModal();
  renderCards();

  // Refresh metadata dynamically from Tauri manifest when running inside the desktop app.
  void invoke<BundledTestSampleMeta[]>('list_bundled_test_samples')
    .then((remote) => {
      if (disposed || !Array.isArray(remote) || remote.length === 0) return;
      listItems = remote;
      renderCards();
    })
    .catch(() => { /* BUNDLED_TEST_SAMPLES fallback already rendered */ });
}
