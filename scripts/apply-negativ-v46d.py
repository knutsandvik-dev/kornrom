#!/usr/bin/env python3
"""v4.6D: preflight status summary for sidecar-based TIFF batch export."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeBatchExport.ts'
if not p.exists():sys.exit('FEIL: batchdialog mangler')
s=p.read_text(encoding='utf-8')
if 'kr46dRefresh' in s:print('v4.6D allerede installert');sys.exit(0)
if 'load_negative_sidecar' not in s:sys.exit('AVBRUTT: v4.5A-4 sidecar-eksport mangler. Ingen filer endret.')
anchor="  const progress = document.createElement('progress');"
start="  start.addEventListener('click',async () => {"
if s.count(anchor)!=1 or s.count(start)!=1:sys.exit('AVBRUTT: batchdialogen har endret struktur. Ingen filer endret.')
addition='''  const kr46dStatus = document.createElement('p');
  kr46dStatus.className = 'kr46d-status';
  kr46dStatus.setAttribute('aria-live', 'polite');
  const kr46dRefresh = document.createElement('button');
  kr46dRefresh.type = 'button';
  kr46dRefresh.textContent = 'Oppdater oversikt';
  let kr46dBusy = false;
  async function kr46dScan(): Promise<void> {
    if (kr46dBusy || busy) return;
    kr46dBusy = true; kr46dRefresh.disabled = true;
    const files = targets();
    kr46dStatus.textContent = `Kontrollerer ${files.length} negativer…`;
    let ready = 0, untreated = 0, invalid = 0;
    for (const f of files) {
      try {
        const text = await invoke<string | null>('load_negative_sidecar', { fileId: f.id });
        if (!text) untreated++;
        else {
          const obj: unknown = JSON.parse(text);
          if (obj && typeof obj === 'object' && 'settings' in obj) ready++;
          else invalid++;
        }
      } catch { invalid++; }
    }
    kr46dStatus.textContent = `${ready} klare · ${untreated} ubehandlede · ${invalid} ugyldige sidecar. ` +
      'Eksporterte kopier kontrolleres ved lagring.';
    kr46dBusy = false; kr46dRefresh.disabled = false;
  }
  kr46dRefresh.addEventListener('click', () => { void kr46dScan(); });
  scope.addEventListener('change', () => { void kr46dScan(); });
'''
s=s.replace(anchor,addition+anchor,1)
# Append controls without removing existing handlers or library refresh.
append="  dialog.append(title,note,scope,existing,summary,progress,start,cancel,close,output);"
if s.count(append)!=1:sys.exit('AVBRUTT: dialogmontering endret. Ingen filer endret.')
s=s.replace(append,"  dialog.append(title,note,scope,existing,summary,kr46dStatus,kr46dRefresh,progress,start,cancel,close,output);",1)
s=s.replace("  document.body.append(dialog); update(); dialog.showModal();","  document.body.append(dialog); update(); dialog.showModal(); void kr46dScan();",1)
b=p.with_name(p.name+'.for-negativ-v46d')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert negativeBatchExport.ts')
