#!/usr/bin/env python3
"""Kornrom trinn 27: sammenlign 2-4 bilder. Kjør fra prosjektroten.
Lager *.for-trinn27 før endring. Kan kjøres flere ganger.
"""
from pathlib import Path
import shutil, sys
root = Path(__file__).resolve().parent.parent
main = root / 'src/main.ts'
errors = []
if not main.exists(): errors.append('src/main.ts mangler')
for f in ('src/library/compareView.ts', 'src/library/compareView.css'):
    if not (root / f).exists(): errors.append(f + ' mangler')
if not errors:
    s = main.read_text()
    edits = [
      ('from "./library/compareView";',
       'import { FilterBar } from "./library/filterBar";',
       'import { FilterBar } from "./library/filterBar";\nimport { CompareView } from "./library/compareView";'),
      ('const compareView = new CompareView(',
       'const marking = new Marking(',
       '''// Trinn 27: sammenlign valgte bilder side ved side.
const compareView = new CompareView({
  updated: (file) => {
    for (const f of [...state.allFiles, ...state.files]) {
      if (f.id === file.id) { f.rating = file.rating; f.flag = file.flag; f.label = file.label; }
    }
    grid.setFiles(state.files, false);
    showInfo(state.selectedFile);
  },
  status: (text, isError) => setStatus(text, isError),
});
const compareButton = document.createElement("button");
compareButton.type = "button";
compareButton.className = "small";
compareButton.textContent = "Sammenlign…";
compareButton.title = "Sammenlign 2–4 valgte bilder (C)";
compareButton.addEventListener("click", () => compareView.open(selectedFiles()));
el("library-view").querySelector(".toolbar")?.append(compareButton);
document.addEventListener("keydown", (ev) => {
  if (state.mode !== "library" || compareView.isOpen || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const target = ev.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
  if (target instanceof HTMLElement && target.isContentEditable) return;
  if (ev.key.toLowerCase() === "c") { ev.preventDefault(); compareView.open(selectedFiles()); }
});

const marking = new Marking('''),
    ]
    for marker, old, new in edits:
        if marker in s: continue
        if old not in s: errors.append(f'src/main.ts: fant ikke {old!r}')
        else: s = s.replace(old, new, 1)
    if not errors and s != main.read_text():
        backup = main.with_name(main.name + '.for-trinn27')
        if not backup.exists(): shutil.copy2(main, backup)
        main.write_text(s)
if errors:
    print('FEIL:')
    for e in errors: print(' ', e)
    sys.exit(1)
print('Trinn 27 koblet inn. Sikkerhetskopi: src/main.ts.for-trinn27')
