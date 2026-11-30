#!/usr/bin/env python3
"""Trinn 31B-2: filmstripe i redigeringsvisningen. Sikkerhetskopi og idempotens."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/main.ts'
if not p.is_file():sys.exit('FEIL: src/main.ts finnes ikke')
if not (root/'src/ui/filmstrip.ts').is_file():sys.exit('FEIL: src/ui/filmstrip.ts mangler')
s=p.read_bytes().decode('utf-8',errors='surrogateescape')
if any(0xDC80<=ord(c)<=0xDCFF for c in s):sys.exit('AVBRUTT: main.ts inneholder ugyldig UTF-8. Ingen filer endret.')
if 'new Filmstrip(' in s:
 print('Trinn 31B-2 allerede installert');sys.exit(0)
# Append after app init: access existing editor, state and status function.
s='import { Filmstrip } from "./ui/filmstrip";\n'+s+'''
// Trinn 31B-2: filmstripe, kun i redigeringsvisningen.
const krFilmstripContainer = document.getElementById("develop-view") ?? document.getElementById("editor-view");
if (krFilmstripContainer) {
  const filmstrip = new Filmstrip(krFilmstripContainer, {
    files: () => state.files,
    current: () => editor.active ? editor.currentFile : null,
    open: (file) => { editor.open(file); filmstrip.sync(); },
    changed: (file) => {
      for (const f of [...state.allFiles, ...state.files]) {
        if (f.id === file.id) { f.rating = file.rating; f.flag = file.flag; f.label = file.label; }
      }
      grid.setFiles(state.files, false);
    },
    status: (text, error) => setStatus(text, error),
  });
  // Only refresh visible thumbnails while editing; no RAW decoding or repeated DOM rebuilds.
  window.setInterval(() => { if (editor.active) filmstrip.sync(); }, 500);
}
'''
b=p.with_name(p.name+'.for-trinn31b2')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/main.ts. Filmstripe installert dersom develop-view/editor-view finnes.')
