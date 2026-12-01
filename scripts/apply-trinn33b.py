#!/usr/bin/env python3
"""Kornrom 33B: compact filmstrip, whole-photo thumbnails, format and mark badges.
Only edits src/ui/filmstrip.ts and filmstrip.css; backup and atomic preflight.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/ui/filmstrip.ts'
css=root/'src/ui/filmstrip.css'
if not p.is_file() or not css.is_file():sys.exit('FEIL: trinn 31B-2 filmstrip.ts/css mangler')
s=p.read_text(encoding='utf-8')
if 'TRINN33B' in s:print('Trinn 33B er allerede installert');sys.exit(0)
changes=[
("  private visible = true;", "  private visible = true;\n  private thumbHeight = 84; // TRINN33B"),
("    this.root.className = 'kr-filmstrip';", """    try { const n = Number(localStorage.getItem('kornrom.filmstrip.height.v1')); if (n >= 60 && n <= 140) this.thumbHeight = n; } catch { /* optional */ }
    this.root.className = 'kr-filmstrip';
    this.root.style.setProperty('--kr-filmstrip-img-height', `${this.thumbHeight}px`);"""),
("    header.append(this.toggle, this.label);", """    const sizeLabel = document.createElement('label');
    sizeLabel.className = 'kr-filmstrip-size';
    sizeLabel.textContent = 'Høyde';
    const size = document.createElement('input');
    size.type = 'range'; size.min = '60'; size.max = '140'; size.step = '10';
    size.value = String(this.thumbHeight);
    size.setAttribute('aria-label', 'Høyde på filmstripens miniatyrer');
    size.addEventListener('input', () => {
      this.thumbHeight = Number(size.value);
      this.root.style.setProperty('--kr-filmstrip-img-height', `${this.thumbHeight}px`);
      try { localStorage.setItem('kornrom.filmstrip.height.v1', String(this.thumbHeight)); } catch { /* optional */ }
      window.dispatchEvent(new Event('resize'));
    });
    sizeLabel.append(size);
    header.append(this.toggle, this.label, sizeLabel);"""),
("    open.append(img, name); open.addEventListener('click', () => this.host.open(file));", """    const photo = document.createElement('span'); photo.className = 'kr-filmstrip-photo';
    const type = document.createElement('span'); type.className = 'kr-filmstrip-type';
    const ext = file.fileName.split('.').pop()?.toUpperCase() ?? '';
    type.textContent = ['CR2','CR3','NEF','RAF','ARW','DNG','ORF','RW2'].includes(ext) ? 'RAW' : ext === 'JPEG' ? 'JPG' : ext;
    photo.append(img, type);
    open.append(photo, name); open.addEventListener('click', () => this.host.open(file));"""),
("    stars.textContent = file.rating > 0 ? `★ ${file.rating}` : '☆';", "    stars.textContent = file.rating > 0 ? `${'★'.repeat(Math.min(5, file.rating))}` : '☆☆☆☆☆';"),
("    flag.textContent = file.flag === -1 ? '✕' : '⚑';", """    flag.textContent = file.flag === -1 ? '✕' : file.flag === 1 ? '⚑' : '○';
    flag.classList.toggle('picked', file.flag === 1);
    flag.classList.toggle('rejected', file.flag === -1);"""),
]
errors=[]
for old,new in changes:
 if s.count(old)!=1:errors.append(f'Forventet ett treff, fant {s.count(old)}: {old[:65]}')
 else:s=s.replace(old,new,1)
newcss=root/'src/ui/filmstrip33b.css'
if not newcss.is_file():errors.append('src/ui/filmstrip33b.css mangler')
if errors:
 print('AVBRUTT. Ingen filer endret:');print('\n'.join(errors));sys.exit(1)
s=s.replace("import './filmstrip.css';", "import './filmstrip.css';\nimport './filmstrip33b.css';",1)
backup=p.with_name(p.name+'.for-trinn33b')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/ui/filmstrip.ts; sikkerhetskopi:',backup.name)
