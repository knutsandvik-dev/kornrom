#!/usr/bin/env python3
"""Kornrom 32: review mode in library. Atomic, repeatable, with backup."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/main.ts'
if not p.is_file():sys.exit('FEIL: src/main.ts mangler')
if not (root/'src/library/reviewMode.ts').is_file():sys.exit('FEIL: reviewMode.ts mangler')
try:s=p.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: main.ts er ikke gyldig UTF-8. Ingen filer endret.')
if 'new ReviewMode(' in s:print('Trinn 32 er allerede installert');sys.exit(0)
# Reuse existing application state and selection. The button is attached to the library toolbar.
if 'function selectedFiles()' not in s or 'state.files' not in s or 'grid.setFiles' not in s:
 sys.exit('AVBRUTT: mangler bibliotekintegrasjon fra trinn 12. Ingen filer endret.')
addition='''
// Trinn 32: gjennomgangsmodus, uforstyrret vurdering av bilder.
const reviewMode = new ReviewMode({
  files: () => state.files,
  selected: () => selectedFiles()[0] ?? state.selectedFile,
  updated: (file) => {
    for (const f of [...state.allFiles, ...state.files]) {
      if (f.id === file.id) { f.rating = file.rating; f.flag = file.flag; f.label = file.label; }
    }
    grid.setFiles(state.files, false);
  },
  status: (text, error) => setStatus(text, error),
});
const reviewButton = document.createElement('button');
reviewButton.type = 'button';
reviewButton.className = 'small';
reviewButton.textContent = 'Gjennomgang';
reviewButton.title = 'Vurder bilder ett om gangen (Ctrl+Shift+R)';
reviewButton.addEventListener('click', () => reviewMode.open());
el('library-view').querySelector('.toolbar')?.append(reviewButton);
document.addEventListener('keydown', ev => {
  if (state.mode !== 'library' || reviewMode.active) return;
  if (!(ev.ctrlKey || ev.metaKey) || !ev.shiftKey || ev.key.toLowerCase() !== 'r') return;
  ev.preventDefault(); reviewMode.open();
});
'''
s='import { ReviewMode } from "./library/reviewMode";\n'+s+addition
b=p.with_name(p.name+'.for-trinn32')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/main.ts. Sikkerhetskopi:',b.name)
