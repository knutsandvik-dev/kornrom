#!/usr/bin/env python3
"""Auto queue library rescan after successful negative TIFF batch export."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
main=r/'src/main.ts'; dialog=r/'src/negative/negativeBatchExport.ts'
if not main.is_file() or not dialog.is_file():sys.exit('FEIL: src/main.ts eller negativeBatchExport.ts mangler')
try:m=main.read_text(encoding='utf-8'); d=dialog.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8. Ingen filer endret')
if 'kr45cAfterExport' in m and 'kr45cAfterExport' in d:print('v4.5C allerede installert');sys.exit(0)
patches=[
 (main,"openNegativeBatchExport(selectedFiles(), state.files)","""openNegativeBatchExport(selectedFiles(), state.files, async (savedCount) => {
    // kr45cAfterExport: queue one rescan per online library root, not per TIFF.
    if (savedCount < 1) return;
    const online = state.roots.filter(root => root.online);
    if (!online.length) { setStatus('TIFF lagret, men ingen bibliotekmapper er tilkoblet. Skann senere.', true); return; }
    const results = await Promise.allSettled(online.map(root => api.rescanRoot(root.id)));
    const failed = results.filter(result => result.status === 'rejected').length;
    if (failed) setStatus(`TIFF lagret. ${failed} mapper kunne ikke skannes automatisk.`, true);
    else setStatus(`${savedCount} TIFF-kopier lagret. Bibliotekskanning startet.`);
    // The existing library-changed event refreshes grid and thumbnails after scanning.
  })"""),
 (dialog,"export function openNegativeBatchExport(selected: readonly BatchFile[], visible: readonly BatchFile[]): void {", """export function openNegativeBatchExport(
  selected: readonly BatchFile[], visible: readonly BatchFile[],
  kr45cAfterExport?: (savedCount: number) => Promise<void>,
): void {"""),
 (dialog,"    busy = false; close.disabled = false; scope.disabled = false; existing.disabled = false; cancel.disabled = true; update();", """    if (saved > 0 && kr45cAfterExport) {
      try {
        await kr45cAfterExport(saved);
        const info = document.createElement('p');
        info.textContent = 'Biblioteket skannes automatisk. Nye TIFF-miniatyrer vises når skanningen er ferdig.';
        output.append(info);
      } catch (err) {
        const info = document.createElement('p');
        info.textContent = `Automatisk bibliotekoppdatering feilet: ${String(err)}`;
        output.append(info);
      }
    }
    busy = false; close.disabled = false; scope.disabled = false; existing.disabled = false; cancel.disabled = true; update();"""),
]
new={main:m,dialog:d}
for path,old,replacement in patches:
 text=new[path]
 if text.count(old)!=1:sys.exit(f'AVBRUTT: {path.name}: {text.count(old)} treff for {old[:85]}. Ingen filer endret.')
 new[path]=text.replace(old,replacement,1)
for path,text in new.items():
 if text== (m if path==main else d):continue
 backup=path.with_name(path.name+'.for-negativ-v45c')
 if not backup.exists():shutil.copy2(path,backup)
 path.write_text(text,encoding='utf-8')
 print('Oppdatert',path.relative_to(r))
