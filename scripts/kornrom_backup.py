#!/usr/bin/env python3
"""Consistent SQLite backup using sqlite3 backup API; no sidecar deletion."""
import argparse, os, sqlite3, sys, tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path


def default_db_path() -> Path:
    home = Path.home()
    if sys.platform == 'win32':
        base = Path(os.environ.get('APPDATA', home / 'AppData/Roaming'))
        return base / 'no.kornrom.app/katalog.sqlite'
    if sys.platform == 'darwin':
        return home / 'Library/Application Support/no.kornrom.app/katalog.sqlite'
    base = Path(os.environ.get('XDG_DATA_HOME', home / '.local/share'))
    return base / 'no.kornrom.app/katalog.sqlite'


def backup(source: Path, dest_dir: Path) -> Path:
    if not source.is_file():
        raise FileNotFoundError(source)
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / ('katalog-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.sqlite')
    fd, tempname = tempfile.mkstemp(prefix='.kornrom-', suffix='.sqlite', dir=dest_dir)
    os.close(fd)
    temp = Path(tempname)
    try:
        with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True, timeout=10)) as src:
            with closing(sqlite3.connect(temp, timeout=10)) as dst:
                dst.execute('PRAGMA busy_timeout=5000')
                src.backup(dst)
                dst.execute('PRAGMA journal_mode=DELETE').fetchone()
                rows = [r[0] for r in dst.execute('PRAGMA integrity_check').fetchall()]
                if rows != ['ok']:
                    raise RuntimeError('Backup integrity check: ' + '; '.join(rows))
        temp.replace(target)
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
    return target


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--db', type=Path, default=default_db_path())
    p.add_argument('--out', type=Path, default=Path.home() / 'Documents/Kornrom-backup')
    a=p.parse_args()
    try:print('Sikkerhetskopi:',backup(a.db,a.out));return 0
    except Exception as e:print('FEIL:',e,file=sys.stderr);return 1
if __name__=='__main__':sys.exit(main())
