#!/usr/bin/env python3
"""Safely serialize sidecar writes and await before navigating the negative roll."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
editor=root/'src/negative/negativeConverter.ts'; roll=root/'src/negative/negativeRoll.ts'
if not editor.is_file() or not roll.is_file():sys.exit('FEIL: installer v4.6C-1 forst')
try:s=editor.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: editor er ikke UTF-8')
if 'flushNegativeSidecarBeforeNavigate' in s:print('v4.6C-2 allerede installert');sys.exit(0)
start=s.find('  async function writeSidecar(): Promise<void> {')
end=s.find('  function schedule() {',start)
call='  installNegativeRoll(dialog, raw?.fileId);'
if start<0 or end<0 or s.count(call)!=1 or 'sidecarTimer' not in s:
 sys.exit('AVBRUTT: ukjent sidecar/Negativlab-struktur; ingen filer endret')
replacement='''  // Serialize writes so an older autosave cannot overwrite a newer snapshot.
  let sidecarQueue: Promise<void> = Promise.resolve();
  let sidecarError: unknown = null;
  function writeSidecar(): Promise<void> {
    if (!raw || !source || !sidecarEnabled || applyingStored) return Promise.resolve();
    const fileId = raw.fileId;
    const json = JSON.stringify({ version: 1, settings: snapshot() });
    sidecarStatus.textContent = 'Sidecar: lagrer…';
    const job = sidecarQueue.catch(() => {}).then(async () => {
      await invoke<void>('save_negative_sidecar', { fileId, json });
      sidecarError = null;
      sidecarStatus.textContent = 'Sidecar: lagret';
    }).catch((err: unknown) => {
      sidecarError = err;
      sidecarStatus.textContent = `Sidecar: lagring feilet (${String(err)})`;
      throw err;
    });
    sidecarQueue = job;
    return job;
  }
  async function flushNegativeSidecarBeforeNavigate(): Promise<boolean> {
    window.clearTimeout(sidecarTimer);
    if (!raw || !source || !sidecarEnabled || applyingStored) {
      sidecarStatus.textContent = 'Sidecar: kan ikke lagre – bildebytte stoppet';
      return false;
    }
    try {
      // Snapshot taken now; queued behind any earlier write.
      await writeSidecar();
      return sidecarError === null;
    } catch { return false; }
  }
'''
s=s[:start]+replacement+s[end:]
s=s.replace(call,'  installNegativeRoll(dialog, raw?.fileId, flushNegativeSidecarBeforeNavigate);',1)
s=s.replace('void writeSidecar();', 'void writeSidecar().catch(() => {});')
# Check payload exists before changing any files.
if 'beforeNavigate?: () => Promise<boolean>' not in roll.read_text(encoding='utf-8'):
 sys.exit('AVBRUTT: mangler oppdatert negativeRoll.ts')
b=editor.with_name(editor.name+'.for-negativ-v46c2')
if not b.exists():shutil.copy2(editor,b)
editor.write_text(s,encoding='utf-8')
print('Oppdatert negativeConverter.ts; navigasjon venter pa bekreftet sidecar-lagring')
