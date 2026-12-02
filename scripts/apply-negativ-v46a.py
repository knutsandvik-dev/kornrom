#!/usr/bin/env python3
"""Add compact Negativlab layout, preserving existing controls and handlers."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
p=r/'src/negative/negativeConverter.ts'
if not p.is_file():sys.exit('FEIL: negativmodulen mangler')
s=p.read_text(encoding='utf-8')
if 'installNegativeLabLayout' in s:print('v4.6A allerede installert');sys.exit(0)
changes=[
("import './negativeCrop31.css';", "import './negativeCrop31.css';\nimport { installNegativeLabLayout } from './negativeLabLayout';"),
("  dialog.append(heading, info, input, baseText, controls, rgbGroup, geomControls, cropBar, cropWrap, status, actions);", """  dialog.append(heading, info, input, baseText, controls, rgbGroup, geomControls, cropBar, cropWrap, status, actions);
  installNegativeLabLayout(dialog, {
    controls, rgb: rgbGroup, geometry: geomControls, crop: cropBar,
    actions, image: cropWrap,
  });"""),
]
for a,b in changes:
 if s.count(a)!=1:sys.exit(f'AVBRUTT: {s.count(a)} treff for {a[:80]}. Ingen filer endret.')
 s=s.replace(a,b,1)
if not (r/'src/negative/negativeLabLayout.ts').is_file():sys.exit('FEIL: layoutmodul mangler')
b=p.with_name(p.name+'.for-negativ-v46a')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts')
