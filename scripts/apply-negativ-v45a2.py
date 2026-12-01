#!/usr/bin/env python3
"""Connect negative editor to v4.5A sidecar with localStorage fallback."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
p=r/'src/negative/negativeConverter.ts'
if not p.is_file():sys.exit('FEIL: src/negative/negativeConverter.ts mangler')
s=p.read_text(encoding='utf-8')
if 'load_negative_sidecar' in s:print('Sidecar-integrasjon allerede installert');sys.exit(0)
changes=[
("import { copyNegativeSettings, getNegativeSettings, type NegativeSettings } from './negativeBatch';", "import { copyNegativeSettings, getNegativeSettings, sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';"),
("  const copyAll = document.createElement('button');", """  let sidecarTimer = 0;
  let applyingStored = false;
  let sidecarEnabled = false;
  const sidecarStatus = document.createElement('output');
  sidecarStatus.setAttribute('aria-live', 'polite');
  sidecarStatus.textContent = 'Sidecar: ikke lagret';
  const copyAll = document.createElement('button');"""),
("  actions.append(reset, exportButton, saveCopy, copyAll, close);", "  actions.append(reset, exportButton, saveCopy, copyAll, sidecarStatus, close);"),
("  function schedule() { window.clearTimeout(job); job = window.setTimeout(render, 120); }", """  async function writeSidecar(): Promise<void> {
    if (!raw || !source || !sidecarEnabled || applyingStored) return;
    try {
      const json = JSON.stringify({ version: 1, settings: snapshot() });
      await invoke<void>('save_negative_sidecar', { fileId: raw.fileId, json });
      sidecarStatus.textContent = 'Sidecar: lagret';
    } catch (err) {
      sidecarStatus.textContent = `Sidecar: lagring feilet (${String(err)})`;
    }
  }
  function schedule() {
    window.clearTimeout(job); job = window.setTimeout(render, 120);
    if (raw && sidecarEnabled && !applyingStored) {
      window.clearTimeout(sidecarTimer);
      sidecarStatus.textContent = 'Sidecar: venter på lagring…';
      sidecarTimer = window.setTimeout(() => { void writeSidecar(); }, 900);
    }
  }"""),
("          const stored = getNegativeSettings(raw.fileId);\n          if (stored) applySettings(stored);", """          applyingStored = true;
          try {
            const sidecar = await invoke<string | null>('load_negative_sidecar', { fileId: raw.fileId });
            const stored = sidecar
              ? sanitizeNegativeSettings((JSON.parse(sidecar) as { settings: unknown }).settings)
              : getNegativeSettings(raw.fileId);
            if (stored) applySettings(stored);
            sidecarStatus.textContent = sidecar ? 'Sidecar: lastet' : 'Sidecar: klar (lokale innstillinger beholdt)';
            sidecarEnabled = true;
          } catch (err) {
            sidecarStatus.textContent = `Sidecar: lesefeil (${String(err)}). Redigering kan fortsette.`;
            const local = getNegativeSettings(raw.fileId);
            if (local) applySettings(local);
            sidecarEnabled = false; // do not overwrite a damaged sidecar
          } finally { applyingStored = false; }
          render();"""),
]
for old,new in changes:
 if s.count(old)!=1:sys.exit(f'AVBRUTT: fant {s.count(old)} treff på {old[:75]}. Ingen filer endret.')
 s=s.replace(old,new,1)
b=p.with_name(p.name+'.for-negativ-v45a2')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts')
