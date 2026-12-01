#!/usr/bin/env python3
"""Add experimental batch TIFF dialog to Kornrom library toolbar."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/main.ts'
if not p.exists():sys.exit('FEIL: src/main.ts mangler')
s=p.read_text(encoding='utf-8')
if 'openNegativeBatchExport' in s:print('Batchdialog allerede installert');sys.exit(0)
changes=[
 ("import { openNegativeConverterFromArw } from './negative/negativeConverter';", "import { openNegativeConverterFromArw } from './negative/negativeConverter';\nimport { openNegativeBatchExport } from './negative/negativeBatchExport';"),
 ("el('library-view').querySelector('.toolbar')?.append(pasteNegativeButton, pasteAllNegativeButton);", """el('library-view').querySelector('.toolbar')?.append(pasteNegativeButton, pasteAllNegativeButton);
const batchNegativeButton = document.createElement('button');
batchNegativeButton.type = 'button'; batchNegativeButton.className = 'small';
batchNegativeButton.textContent = 'Lagre konverterte negativer…';
batchNegativeButton.title = 'Eksperimentell fulloppløselig TIFF-eksport';
batchNegativeButton.addEventListener('click', () =>
  openNegativeBatchExport(selectedFiles(), state.files));
el('library-view').querySelector('.toolbar')?.append(batchNegativeButton);"""),
]
for a,b in changes:
 if s.count(a)!=1:sys.exit(f'AVBRUTT: {s.count(a)} treff for {a[:70]}. Ingen filer endret.')
 s=s.replace(a,b,1)
for rel in ('src/negative/negativeBatchExport.ts','src/negative/negativeBatchExport.css'):
 if not (root/rel).exists():sys.exit(f'AVBRUTT: {rel} mangler')
bak=p.with_name(p.name+'.for-negativ-batch-ui')
if not bak.exists():shutil.copy2(p,bak)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/main.ts')
