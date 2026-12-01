#!/usr/bin/env python3
"""Add save-copy-to-library action to v4 negative dialog. Transactional preflight."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
files={
 'src/negative/negativeConverter.ts':[
  ("import './negativeCrop31.css';", "import './negativeCrop31.css';\nimport { invoke } from '@tauri-apps/api/core';"),
  ("  actions.append(reset, exportButton, close);", """  const saveCopy = document.createElement('button');
  saveCopy.type = 'button'; saveCopy.textContent = 'Lagre kopi i bibliotek';
  saveCopy.disabled = true;
  actions.append(reset, exportButton, saveCopy, close);"""),
  ("        exportButton.disabled = false;\n        render();", "        exportButton.disabled = false; saveCopy.disabled = false;\n        render();"),
  ("  dialog.showModal();", """  saveCopy.addEventListener('click', async () => {
    if (!source || raw?.fileId == null) {
      status.textContent = 'Velg først et bilde fra Kornrom-biblioteket.';
      return;
    }
    saveCopy.disabled = true;
    try {
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG-koding feilet')), 'image/png'));
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      const path = await invoke<string>('save_negative_copy', { fileId: raw.fileId, bytes });
      status.textContent = `Kopi lagret: ${path}. Skann mappen på nytt i biblioteket for å vise bildet.`;
    } catch (err) { status.textContent = `Kunne ikke lagre kopi: ${String(err)}`; }
    finally { saveCopy.disabled = false; }
  });
  dialog.showModal();"""),
 ],
 'src-tauri/src/develop/mod.rs':[("mod commands;", "mod commands;\npub mod negative_save;")],
 'src-tauri/src/lib.rs':[("develop::commands::load_export_source,", "develop::commands::load_export_source,\n            develop::negative_save::save_negative_copy,")],
}
# ARW dialog supplies raw.fileId; browser file picker has no library ID.
if 'raw?: { fileId: number; fileName: string }' not in (root / 'src/negative/negativeConverter.ts').read_text(encoding='utf-8'):
 sys.exit('AVBRUTT: mangler ARW-dialog med fileId. Ingen filer endret.')
updates={}
for rel,changes in files.items():
 path=root/rel
 if not path.is_file():sys.exit(f'AVBRUTT: mangler {rel}')
 text=path.read_text(encoding='utf-8')
 for a,b in changes:
  if text.count(a)!=1:sys.exit(f'AVBRUTT: {rel}: fant {text.count(a)} forekomster av {a[:60]}')
  text=text.replace(a,b,1)
 updates[path]=text
if not (root/'src-tauri/src/develop/negative_save.rs').is_file():sys.exit('AVBRUTT: negative_save.rs mangler')
for path,text in updates.items():
 backup=path.with_name(path.name+'.for-negativ-save-copy')
 if not backup.exists():shutil.copy2(path,backup)
 path.write_text(text,encoding='utf-8')
 print('Oppdatert',path.relative_to(root))


