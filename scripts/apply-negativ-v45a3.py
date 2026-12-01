#!/usr/bin/env python3
"""Patch existing Kornrom batch controls to write sidecars (preflight first)."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
main=r/'src/main.ts'; batch=r/'src/negative/negativeBatch.ts'
helper=r/'src/negative/negativeSidecarBatch.ts'
if not main.is_file() or not batch.is_file() or not helper.is_file():sys.exit('AVBRUTT: mangler main.ts, negativeBatch.ts eller negativeSidecarBatch.ts')
try:m=main.read_text(encoding='utf-8');b=batch.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8, ingen filer endret')
if 'saveCopiedNegativeSidecars' in m:print('v4.5A-3 allerede installert');sys.exit(0)
main_changes=[
("import { pasteNegativeSettings } from './negative/negativeBatch';", "import { saveCopiedNegativeSidecars } from './negative/negativeSidecarBatch';"),
("pasteNegativeButton.addEventListener('click', () => {", "pasteNegativeButton.addEventListener('click', async () => {"),
("pasteAllNegativeButton.addEventListener('click', () => {", "pasteAllNegativeButton.addEventListener('click', async () => {"),
("const arw = targets.filter(f => /\\.arw$/i.test(f.fileName));", "const arw = targets.filter(f => /\\.(arw|cr2|cr3|raf|dng)$/i.test(f.fileName));"),
("if (!arw.length) { setStatus('Ingen Sony ARW-filer i utvalget.', true); return; }", "if (!arw.length) { setStatus('Ingen støttede RAW-filer i utvalget.', true); return; }"),
("if (!window.confirm(`Kopiere negativinnstillinger til ${arw.length} ARW-bilder?`)) return;", "if (!window.confirm(`Lagre kopierte negativinnstillinger som sidecar for ${arw.length} RAW-bilder? Eksisterende sidecar-filer kan erstattes.`)) return;"),
("try { const n = pasteNegativeSettings(arw.map(f => f.id));\n    setStatus(`Negativinnstillinger lagret for ${n} bilder. Åpne et negativ for å se resultatet.`);", "try { const result = await saveCopiedNegativeSidecars(arw.map(f => f.id), (done,total) => setStatus(`Lagrer sidecar ${done}/${total}…`));\n    setStatus(`${result.saved} sidecar-filer lagret, ${result.failed} feil.${result.errors.length ? ' ' + result.errors.slice(0,2).join(' | ') : ''}`, result.failed > 0);"),
("const files = state.allFiles.filter(f => /\\.arw$/i.test(f.fileName));", "const files = state.allFiles.filter(f => /\\.(arw|cr2|cr3|raf|dng)$/i.test(f.fileName));"),
("if (!files.length) { setStatus('Ingen ARW-filer i gjeldende visning.', true); return; }", "if (!files.length) { setStatus('Ingen støttede RAW-filer i gjeldende visning.', true); return; }"),
("if (!window.confirm(`Bruke kopierte negativinnstillinger på alle ${files.length} ARW-bildene i denne visningen?`)) return;", "if (!window.confirm(`Lagre sidecar til alle ${files.length} RAW-bildene i denne visningen? Eksisterende sidecar-filer kan erstattes.`)) return;"),
("try { const n = pasteNegativeSettings(files.map(f => f.id));\n    setStatus(`Negativinnstillinger lagret for ${n} ARW-bilder.`);", "try { const result = await saveCopiedNegativeSidecars(files.map(f => f.id), (done,total) => setStatus(`Lagrer sidecar ${done}/${total}…`));\n    setStatus(`${result.saved} sidecar-filer lagret, ${result.failed} feil.${result.errors.length ? ' ' + result.errors.slice(0,2).join(' | ') : ''}`, result.failed > 0);"),
]
batch_changes=[
("export function copyNegativeSettings(settings: NegativeSettings): void {", "export function getCopiedNegativeSettings(): NegativeSettings | null {\n  const raw = localStorage.getItem(COPY);\n  if (!raw) return null;\n  try { return sanitizeNegativeSettings(JSON.parse(raw) as unknown); } catch { return null; }\n}\nexport function copyNegativeSettings(settings: NegativeSettings): void {"),
]
updates={}
for path,text,changes in [(main,m,main_changes),(batch,b,batch_changes)]:
 for old,new in changes:
  if old not in text and '\\.' in old:
   old=old.replace('\\.', '\\\\.')
  if text.count(old)!=1:sys.exit(f'AVBRUTT: {path.name}: {text.count(old)} treff for {old[:85]}. Ingen filer endret.')
  text=text.replace(old,new,1)
 updates[path]=text
for path,text in updates.items():
 backup=path.with_name(path.name+'.for-negativ-v45a3')
 if not backup.exists():shutil.copy2(path,backup)
 path.write_text(text,encoding='utf-8')
 print('Oppdatert',path.relative_to(r))
