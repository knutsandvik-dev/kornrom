#!/usr/bin/env python3
"""Consistent SQLite backup using sqlite3 backup API; no sidecar deletion."""
import argparse, sqlite3, sys
from contextlib import closing
from datetime import datetime
from pathlib import Path

def backup(source: Path, dest_dir: Path) -> Path:
    if not source.is_file():raise FileNotFoundError(source)
    dest_dir.mkdir(parents=True,exist_ok=True)
    target=dest_dir / ('katalog-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.sqlite')
    with closing(sqlite3.connect(source.resolve().as_uri()+'?mode=ro',uri=True)) as src:
        with closing(sqlite3.connect(target)) as dst:
            src.backup(dst)
            result=dst.execute('PRAGMA quick_check').fetchone()[0]
            if result!='ok':raise RuntimeError('Backup integrity check: '+result)
    return target

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--db',type=Path,default=Path.home()/'AppData/Roaming/no.kornrom.app/katalog.sqlite')
    p.add_argument('--out',type=Path,default=Path.home()/'Documents/Kornrom-backup')
    a=p.parse_args()
    try:print('Sikkerhetskopi:',backup(a.db,a.out));return 0
    except Exception as e:print('FEIL:',e,file=sys.stderr);return 1
if __name__=='__main__':sys.exit(main())
