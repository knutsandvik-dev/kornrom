#!/usr/bin/env python3
"""Patch Negativlab navigation, fail without modifying sources on mismatch."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'; m=root/'src/main.ts'
if not p.exists() or not m.exists():sys.exit('FEIL: mangler negativmodul eller main.ts')
try:s=p.read_text(encoding='utf-8'); t=m.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8. Ingen filer endret.')
if 'installNegativeRoll(' in s:print('v4.6C-1 allerede installert');sys.exit(0)
anchor='  document.body.append(dialog);'
mainanchor="const negativeButton = document.createElement('button');"
if s.count(anchor)!=1 or t.count(mainanchor)!=1:
 sys.exit('AVBRUTT: kildekoden avviker fra forventet struktur. Ingen filer endret.')
s="import { installNegativeRoll } from './negativeRoll';\n"+s
s=s.replace(anchor, anchor+'\n  installNegativeRoll(dialog, raw?.fileId);',1)
t="import { setNegativeRoll } from './negative/negativeRoll';\n"+t
addon="""// v4.6C-1: Capture the current library order when Negativlab opens.
negativeButton.addEventListener('click', () => {
  setNegativeRoll(state.allFiles.map(f => ({ id: f.id, fileName: f.fileName, thumb: thumbUrl(f) })));
}, { capture: true });
window.addEventListener('kornrom:negative-roll-open', (event: Event) => {
  const id = (event as CustomEvent<{ id: number }>).detail?.id;
  const file = state.allFiles.find(f => f.id === id);
  if (file) openNegativeConverter({ fileId: file.id, fileName: file.fileName });
});
"""
t=t.replace(mainanchor,mainanchor+'\n'+addon,1)
for f in (p,m):
 backup=f.with_name(f.name+'.for-negativ-v46c1')
 if not backup.exists():shutil.copy2(f,backup)
p.write_text(s,encoding='utf-8');m.write_text(t,encoding='utf-8')
print('Oppdatert negativeConverter.ts og main.ts')
