#!/usr/bin/env python3
"""Install Kornrom negative conversion beta as a separate toolbar action.
No changes to RAW processing, editor settings, or existing exports.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/main.ts'
if not p.is_file():sys.exit('FEIL: src/main.ts mangler')
if not (root/'src/negative/negativeConverter.ts').is_file():sys.exit('FEIL: negativeConverter.ts mangler')
try:s=p.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: src/main.ts er ikke UTF-8. Ingen filer endret.')
if 'openNegativeConverter' in s:
 print('Negativkonvertering er allerede installert.');sys.exit(0)
# Appends after existing application setup; new action in library toolbar.
if "el('library-view')" in s:
 target="el('library-view')"
elif 'el("library-view")' in s:
 target='el("library-view")'
else:sys.exit('AVBRUTT: bibliotekvisningen ble ikke funnet. Ingen filer endret.')
addition=f'''\n// Negativkonvertering v1: separat arbeidsflate for skannede negativfiler.
const negativeButton = document.createElement('button');
negativeButton.type = 'button';
negativeButton.className = 'small';
negativeButton.textContent = 'Negativ…';
negativeButton.title = 'Konverter skannet negativ til positiv (beta)';
negativeButton.addEventListener('click', openNegativeConverter);
{target}.querySelector('.toolbar')?.append(negativeButton);
'''
s='import { openNegativeConverter } from "./negative/negativeConverter";\n'+s+addition
b=p.with_name(p.name+'.for-negativ-v1')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/main.ts; backup:',b.name)
