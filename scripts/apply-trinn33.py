#!/usr/bin/env python3
"""Kornrom 33: compare current and next image from review mode using CompareView.
Validates all edits before writing. Idempotent, creates backups.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
review=root/'src/library/reviewMode.ts'
main=root/'src/main.ts'
if not review.exists() or not main.exists():sys.exit('FEIL: mangler reviewMode.ts eller main.ts')
if not (root/'src/library/compareView.ts').exists():sys.exit('FEIL: trinn 27 (compareView.ts) mangler')
try:r=review.read_text(encoding='utf-8');m=main.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8; ingen filer endret')
if 'TRINN33_COMPARE' in r and 'compare: (first, second)' in m:
 print('Trinn 33 er allerede installert');sys.exit(0)
r_changes=[
 ('  status(message: string, error?: boolean): void;', '''  status(message: string, error?: boolean): void;
  compare(first: FileEntry, second: FileEntry): void; // TRINN33_COMPARE'''),
 ("    const next = this.button('Neste →', () => this.step(1));", "    const next = this.button('Neste →', () => this.step(1));\n    const compare = this.button('Sammenlign neste (C)', () => this.compareNext());"),
 ('    controls.append(prev, next, this.rating, pick, reject, clear, autoLabel);','    controls.append(prev, next, compare, this.rating, pick, reject, clear, autoLabel);'),
 ("      else if (ev.key.toLowerCase() === 'p')", "      else if (ev.key.toLowerCase() === 'c') { ev.preventDefault(); this.compareNext(); }\n      else if (ev.key.toLowerCase() === 'p')"),
 ('  private current(): FileEntry | undefined {', '''  private compareNext(): void {
    if (this.busy) return;
    const first = this.current();
    const second = this.files[this.index + 1];
    if (!first || !second) { this.host.status('Ingen neste bilde å sammenligne.', true); return; }
    // Close review modal before opening the existing comparison modal.
    this.close();
    this.host.compare(first, second);
  }

  private current(): FileEntry | undefined {'''),
]
m_changes=[
 ("  status: (text, error) => setStatus(text, error),\n});\nconst reviewButton", "  status: (text, error) => setStatus(text, error),\n  compare: (first, second) => compareView.open([first, second]),\n});\nconst reviewButton")
]
errors=[]
for text,changes,path in [(r,r_changes,review),(m,m_changes,main)]:
 for old,new in changes:
  if new in text:continue
  if text.count(old)!=1:errors.append(f'{path.name}: fant {text.count(old)} forekomster av {old[:65]!r}')
  else:text=text.replace(old,new,1)
 if path==review:r=text
 else:m=text
if 'const compareView = new CompareView(' not in m:errors.append('main.ts: trinn 27 sammenligningsvisning ikke funnet')
if errors:
 print('AVBRUTT, ingen filer endret:');print('\n'.join(errors));sys.exit(1)
for p,s in [(review,r),(main,m)]:
 if s==p.read_text(encoding='utf-8'):continue
 b=p.with_name(p.name+'.for-trinn33')
 if not b.exists():shutil.copy2(p,b)
 p.write_text(s,encoding='utf-8')
 print('Oppdatert',p.relative_to(root))
