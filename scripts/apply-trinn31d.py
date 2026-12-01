#!/usr/bin/env python3
"""Kornrom 31D: bedre markering og tastaturhjelp i biblioteket.
Ingen endring i eksisterende tastatursnarveier eller lagringslogikk.
"""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src/library/grid.ts'
if not p.is_file():sys.exit('FEIL: src/library/grid.ts finnes ikke')
s=p.read_text(encoding='utf-8')
if 'TRINN31D' in s: print('Trinn 31D er allerede installert');sys.exit(0)
replacements=[
 ('import "./grid31c.css";', 'import "./grid31c.css";\nimport "./grid31d.css"; // TRINN31D'),
 ('    this.installSizeControl();','    this.installSizeControl();\n    this.installHelp();'),
 ('  private readCellSize(): number {','''  private installHelp(): void {
    const bar = document.createElement('div');
    bar.className = 'kr31d-help';
    const caption = document.createElement('span');
    caption.textContent = 'Tips: Ctrl+klikk for flervalg · Shift+klikk for område · Enter for å redigere';
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Snarveier ?';
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Tastatursnarveier i biblioteket');
    const title = document.createElement('h3'); title.textContent = 'Tastatursnarveier';
    const list = document.createElement('ul');
    for (const text of [
      'Piltaster: flytt bildevalg',
      'Shift + piltaster: utvid bildevalg',
      'Ctrl + A: velg alle bilder',
      'Ctrl + klikk: velg flere bilder',
      'Shift + klikk: velg et område',
      'Enter: åpne valgt bilde',
      'Esc: gå tilbake til ett bilde',
    ]) {
      const li = document.createElement('li'); li.textContent = text; list.append(li);
    }
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk';
    close.addEventListener('click', () => dialog.close());
    dialog.append(title, list, close);
    btn.addEventListener('click', () => dialog.showModal());
    bar.append(caption, btn, dialog);
    this.viewport.parentElement?.insertBefore(bar, this.viewport);
  }

  private readCellSize(): number {''')]
for old,new in replacements:
 if s.count(old)!=1:sys.exit(f'AVBRUTT: fant {s.count(old)} forekomster av {old!r}; ingen filer endret')
 s=s.replace(old,new,1)
b=p.with_name(p.name+'.for-trinn31d')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/library/grid.ts. Sikkerhetskopi:',b.name)
