#!/usr/bin/env python3
"""Kornrom 30C del 1: legg RAW-valg i sidecar-innstillinger og panel.
Ingen endring i dekoding: backend-kobling ma fullfores for valg virker pa bildet.
Skriptet er atomisk og idempotent; ingen endring ved manglende markorer.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
settings=root/'src/develop/settings.ts'
checks=[
 ('  rawHighlight: number;', '  masks: LocalMask[];', '''  masks: LocalMask[];
  /** RAW-fremkalling: 0 av, 1 bland, 3 rekonstruer. */
  rawHighlight: number;
  /** RAW-hvitbalanse: 0 kamera, 1 auto. */
  rawWhiteBalance: number;'''),
 ('  rawHighlight: 0,', '  masks: [],', '''  masks: [],
  rawHighlight: 0,
  rawWhiteBalance: 0,'''),
 ('title: "RAW-fremkalling"', '  { title: "Lokale justeringer", extra: "local", sliders: [] },', '''  { title: "Lokale justeringer", extra: "local", sliders: [] },
  { title: "RAW-fremkalling", sliders: [
    { key: "rawHighlight", label: "Høylys (0 av, 1 bland, 3 rekonstruer)", min: 0, max: 3, step: 1, format: (v) => String(v) },
    { key: "rawWhiteBalance", label: "RAW-hvitbalanse (0 kamera, 1 auto)", min: 0, max: 1, step: 1, format: (v) => String(v) },
  ] },''')
]
errors=[]
if not settings.exists(): errors.append('src/develop/settings.ts finnes ikke')
else:
    text=settings.read_text(encoding='utf-8')
    for marker,old,new in checks:
        if marker in text: continue
        if old not in text: errors.append('Mangler markør: '+old[:70])
        else: text=text.replace(old,new,1)
if errors:
    print('Ingen filer endret:')
    for e in errors: print(' -',e)
    sys.exit(1)
if text!=settings.read_text(encoding='utf-8'):
    backup=settings.with_name(settings.name+'.for-trinn30c')
    if not backup.exists(): shutil.copy2(settings,backup)
    settings.write_text(text,encoding='utf-8')
    print('Oppdatert src/develop/settings.ts')
print('30C del 1 ferdig. OBS: RAW-valgene er ikke koblet til LibRaw ennå.')
