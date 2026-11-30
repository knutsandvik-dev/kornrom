#!/usr/bin/env python3
"""Trinn 29: manuell objektivkorrigering. Kjør fra Kornrom-prosjektroten.

Avbryter før endringer hvis et forventet integrasjonspunkt mangler.
Tar sikkerhetskopier med endelsen .for-trinn29. Kan kjøres flere ganger.
"""
from pathlib import Path
import shutil, sys
root = Path(__file__).resolve().parent.parent
changes = {
 'src/develop/settings.ts': [
  ('  lensDistortion: number;', '  masks: LocalMask[];', '''  masks: LocalMask[];
  lensDistortion: number;
  lensVignette: number;
  lensCA: number;'''),
  ('  lensDistortion: 0,', '  masks: [],', '''  masks: [],
  lensDistortion: 0,
  lensVignette: 0,
  lensCA: 0,'''),
  ('title: "Objektivkorrigering"', '  { title: "Lokale justeringer", extra: "local", sliders: [] },', '''  { title: "Lokale justeringer", extra: "local", sliders: [] },
  { title: "Objektivkorrigering", sliders: [
    { key: "lensDistortion", label: "Fortegning", min: -100, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensVignette", label: "Korriger vignettering", min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensCA", label: "Rød/blå fargeforskyvning", min: -100, max: 100, step: 1, format: (v) => plain(v, 0) },
  ] },'''),
 ],
 'src/develop/editor.ts': [
  ('from "../gl/passes/lensCorrection";', 'import { curvePass } from "../gl/passes/curve";', 'import { curvePass } from "../gl/passes/curve";\nimport { lensCorrectionPass } from "../gl/passes/lensCorrection";'),
  ('linear: [lensCorrectionPass,', 'linear: [', 'linear: [lensCorrectionPass, '),
 ],
 'src/develop/settingsClipboard.ts': [
  ('id: "lens"', '  { id: "grain", label: "Korn",', '''  { id: "lens", label: "Objektivkorrigering", keys: ["lensDistortion", "lensVignette", "lensCA"], defaultOn: true },
  { id: "grain", label: "Korn",'''),
 ],
}
errors = []
outputs = {}
for name, edits in changes.items():
    path = root / name
    if not path.exists(): errors.append(f'{name}: filen finnes ikke'); continue
    text = path.read_text(encoding='utf-8')
    for marker, old, new in edits:
        if marker in text: continue
        if old not in text: errors.append(f'{name}: finner ikke {old[:65]!r}'); continue
        text = text.replace(old, new, 1)
    outputs[path] = text
if not (root / 'src/gl/passes/lensCorrection.ts').is_file():
    errors.append('src/gl/passes/lensCorrection.ts mangler: pakk ut ZIP-filen først')
if errors:
    print('Ingen filer endret. Integrasjonen må tilpasses prosjektet:')
    for error in errors: print(' -', error)
    sys.exit(1)
for path, text in outputs.items():
    if text == path.read_text(encoding='utf-8'): continue
    backup = path.with_name(path.name + '.for-trinn29')
    if not backup.exists(): shutil.copy2(path, backup)
    path.write_text(text, encoding='utf-8')
    print('Oppdatert:', path.relative_to(root))
print('Trinn 29 er koblet inn. Kjør npm.cmd run build og test før Git-commit.')
