#!/usr/bin/env python3
"""Kornrom 31: kompakt accordion-layout uten å endre redigeringslogikk."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/develop/panel.ts'
if not p.is_file(): sys.exit('FEIL: src/develop/panel.ts finnes ikke')
s=p.read_text(encoding='utf-8')
if 'applyWorkflowLayout' in s:
 print('Trinn 31 er allerede installert');sys.exit(0)
needle='    container.replaceChildren(frag);'
if s.count(needle)!=1:sys.exit('AVBRUTT: kan ikke finne panelkonstruksjonen. Ingen filer endret.')
if not (root/'src/develop/workflowLayout.ts').is_file():sys.exit('FEIL: workflowLayout.ts mangler')
s=s.replace('import type { Preset } from "../presets/store";', 'import type { Preset } from "../presets/store";\nimport { applyWorkflowLayout } from "./workflowLayout";',1)
s=s.replace(needle,needle+'\n    applyWorkflowLayout(container);',1)
b=p.with_name(p.name+'.for-trinn31')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/develop/panel.ts. Originale kontrollfunksjoner er bevart.')
