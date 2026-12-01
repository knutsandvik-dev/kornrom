#!/usr/bin/env python3
"""Kornrom 34: integrate pairwise winner selection into library toolbar.
Preflight validation; idempotent; makes backup of main.ts.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
main=root/'src/main.ts'
if not main.is_file():sys.exit('FEIL: src/main.ts mangler')
if not (root/'src/library/seriesPicker.ts').is_file():sys.exit('FEIL: seriesPicker.ts mangler')
try:s=main.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: main.ts er ikke gyldig UTF-8; ingen filer endret')
if 'new SeriesPicker(' in s:
 print('Trinn 34 er allerede installert');sys.exit(0)
for marker in ('function selectedFiles()', 'state.files', 'grid.setFiles', "el('library-view')"):
 if marker not in s:sys.exit(f'AVBRUTT: mangler integrasjonspunkt {marker}; ingen filer endret')
addition='''
// Trinn 34: vurder bildepar og velg vinner.
const seriesPicker = new SeriesPicker({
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
const seriesButton = document.createElement('button');
seriesButton.type = 'button';
seriesButton.className = 'small';
seriesButton.textContent = 'Velg beste…';
seriesButton.title = 'Vurder bildepar og velg vinner';
seriesButton.addEventListener('click', () => seriesPicker.open());
el('library-view').querySelector('.toolbar')?.append(seriesButton);
'''
s='import { SeriesPicker } from "./library/seriesPicker";\n'+s+addition
backup=main.with_name(main.name+'.for-trinn34')
if not backup.exists():shutil.copy2(main,backup)
main.write_text(s,encoding='utf-8')
print('Oppdatert src/main.ts; backup:',backup.name)
