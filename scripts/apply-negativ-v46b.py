#!/usr/bin/env python3
"""Integrate status badges into existing filmstrip; fail safely on unknown source."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/ui/filmstrip.ts'
if not p.exists():sys.exit('FEIL: src/ui/filmstrip.ts mangler')
s=p.read_text(encoding='utf-8')
if 'addNegativeBadge' in s:print('v4.6B allerede installert');sys.exit(0)
imp="import { addNegativeBadge } from './negativeStatus';\n"
needle="  private card(file: FileEntry): HTMLElement {"
anchor="    marks.append(stars, flag); item.append(open, marks);"
if s.count(needle)!=1 or s.count(anchor)!=1:sys.exit('AVBRUTT: filmstrip-strukturen er endret. Ingen filer endret.')
s=imp+s
s=s.replace(anchor, anchor+"\n    void addNegativeBadge(item, file, this.host.files().map(f => f.fileName));",1)
b=p.with_name(p.name+'.for-negativ-v46b')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/ui/filmstrip.ts')
