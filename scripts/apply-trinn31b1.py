#!/usr/bin/env python3
"""Kornrom 31B-1: compact header, resizable inspector, zoom grouping."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/main.ts'
if not p.exists():sys.exit('FEIL: src/main.ts mangler')
s=p.read_text(encoding='utf-8')
if 'initCompactWorkspace' in s:
 print('Trinn 31B-1 er allerede installert');sys.exit(0)
# Import at start and initialize once after DOM setup, using ready-state event.
if not (root/'src/ui/compactWorkspace.ts').exists():sys.exit('FEIL: compactWorkspace.ts mangler')
new='''import { initCompactWorkspace } from "./ui/compactWorkspace";
'''+s+'''
// Trinn 31B-1: enhance the existing UI after application initialization.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initCompactWorkspace, { once: true });
} else {
  initCompactWorkspace();
}
'''
b=p.with_name(p.name+'.for-trinn31b1')
if not b.exists():shutil.copy2(p,b)
p.write_text(new,encoding='utf-8')
print('Oppdatert src/main.ts; backup:',b.name)
