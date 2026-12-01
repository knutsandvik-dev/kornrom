#!/usr/bin/env python3
"""Switch TIFF batch export from localStorage to per-image sidecar JSON."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeBatchExport.ts'
if not p.is_file():sys.exit('FEIL: src/negative/negativeBatchExport.ts mangler')
s=p.read_text(encoding='utf-8')
if "load_negative_sidecar" in s:print('v4.5A-4 allerede installert');sys.exit(0)
replacements=[
("import { getNegativeSettings } from './negativeBatch';", "import { sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';"),
("const targets = () => [...new Map((scope.value === 'selected' ? selected : visible)\n    .filter(isRaw).filter(f => getNegativeSettings(f.id) !== null).map(f => [f.id, f])).values()];", """const targets = () => [...new Map((scope.value === 'selected' ? selected : visible)
    .filter(isRaw).map(f => [f.id, f])).values()];
  async function readSidecar(fileId: number): Promise<NegativeSettings | null> {
    const text = await invoke<string | null>('load_negative_sidecar', { fileId });
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') throw new Error('Ugyldig sidecar');
    const record = value as Record<string, unknown>;
    if (record.version !== 1 || !record.settings || typeof record.settings !== 'object') {
      throw new Error('Ukjent sidecar-format');
    }
    return sanitizeNegativeSettings(record.settings);
  }"""),
("summary.textContent = `${n} gjennomgåtte RAW-bilder klare.` + (n > 100 ? ' Maks 100 per kjøring.' : '');", "summary.textContent = `${n} RAW-bilder valgt. Sidecar kontrolleres ved eksport.` + (n > 100 ? ' Maks 100 per kjøring.' : '');"),
("const s = getNegativeSettings(f.id);\n      if (!s) { skipped++; progress.value++; continue; }", """let s: NegativeSettings | null;
      try { s = await readSidecar(f.id); }
      catch (err) {
        failed++; lines.push(`${f.fileName}: sidecar kunne ikke leses (${String(err)})`);
        progress.value++; continue;
      }
      if (!s) {
        skipped++; lines.push(`${f.fileName}: mangler negativ-sidecar`);
        progress.value++; continue;
      }"""),
("`${saved} lagret, ${skipped} hoppet over, ${failed} feil${stop ? ', avbrutt' : ''}. Skann bildemappen på nytt for å se TIFF-filene.`", "`${saved} lagret, ${skipped} hoppet over (inkl. manglende sidecar), ${failed} feil${stop ? ', avbrutt' : ''}. Skann bildemappen på nytt for å se TIFF-filene.`"),
]
for old,new in replacements:
 count=s.count(old)
 if count!=1:sys.exit(f'AVBRUTT: {count} treff på {old[:90]!r}. Ingen filer endret.')
 s=s.replace(old,new,1)
b=p.with_name(p.name+'.for-negativ-v45a4')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeBatchExport.ts')
