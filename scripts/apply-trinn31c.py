#!/usr/bin/env python3
"""Kornrom 31C: compact, adjustable virtual library grid. No RAW changes."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/library/grid.ts'
if not p.is_file():sys.exit('FEIL: src/library/grid.ts mangler')
s=p.read_text(encoding='utf-8')
if 'TRINN31C_GRID' in s:
 print('Trinn 31C er allerede installert');sys.exit(0)
changes=[
('import "./grid.css";', 'import "./grid.css";\nimport "./grid31c.css";'),
('const TARGET_CELL = 180;', 'const TARGET_CELL = 180; // TRINN31C_GRID'),
('  private cellW = TARGET_CELL;', '''  private targetCell = this.readCellSize();
  private cellW = TARGET_CELL;'''),
('    viewport.append(this.spacer);','''    viewport.append(this.spacer);
    this.installSizeControl();'''),
('    this.cols = Math.max(1, Math.floor(width / TARGET_CELL));','    this.cols = Math.max(1, Math.floor(width / this.targetCell));'),
('    parts.badge.hidden = !file.hasEdit;', '''    parts.badge.hidden = !file.hasEdit;
    cell.dataset.filetype = file.fileName.split('.').pop()?.toUpperCase() ?? '';
    cell.title = `${file.fileName} · ${file.rating ?? 0} stjerner${file.flag === 1 ? ' · Valgt' : file.flag === -1 ? ' · Forkastet' : ''}`;'''),
('  private layout(): void {', '''  private readCellSize(): number {
    try {
      const n = Number(localStorage.getItem('kornrom.grid.cell.v1'));
      return Number.isFinite(n) && n >= 110 && n <= 320 ? n : TARGET_CELL;
    } catch { return TARGET_CELL; }
  }

  private installSizeControl(): void {
    const bar = document.createElement('div');
    bar.className = 'kr31c-sizebar';
    const label = document.createElement('label');
    label.textContent = 'Miniatyrer';
    const input = document.createElement('input');
    input.type = 'range'; input.min = '110'; input.max = '320'; input.step = '10';
    input.value = String(this.targetCell);
    input.setAttribute('aria-label', 'Størrelse på miniatyrer');
    const out = document.createElement('output');
    out.textContent = `${this.targetCell} px`;
    label.append(input);
    bar.append(label, out);
    this.viewport.parentElement?.insertBefore(bar, this.viewport);
    input.addEventListener('input', () => {
      const oldCols = this.cols;
      const oldRow = Math.floor(this.viewport.scrollTop / Math.max(1, this.cellH));
      this.targetCell = Number(input.value);
      out.textContent = `${this.targetCell} px`;
      this.layout();
      this.viewport.scrollTop = Math.max(0, Math.floor(oldRow * oldCols / this.cols) * this.cellH);
      this.schedule();
      try { localStorage.setItem('kornrom.grid.cell.v1', String(this.targetCell)); } catch { /* optional */ }
    });
  }

  private layout(): void {''')]
errors=[]
for old,new in changes:
 if s.count(old)!=1:errors.append(f'Forventet ett treff, fant {s.count(old)}: {old[:65]}')
 else:s=s.replace(old,new,1)
if errors:
 print('AVBRUTT. Ingen filer endret:');print('\n'.join(errors));sys.exit(1)
b=p.with_name(p.name+'.for-trinn31c')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/library/grid.ts; sikkerhetskopi:',b.name)
