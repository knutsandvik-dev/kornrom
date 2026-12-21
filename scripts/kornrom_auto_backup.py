"""Kornrom v4.7E-1: safe scheduled catalog backup, no RAW/sidecar changes."""
import argparse
import datetime as dt
import os
from pathlib import Path
import sqlite3
import sys
import tempfile


def default_db_path() -> Path:
    home = Path.home()
    if sys.platform == 'win32':
        base = Path(os.environ.get('APPDATA', home / 'AppData/Roaming'))
        return base / 'no.kornrom.app/katalog.sqlite'
    if sys.platform == 'darwin':
        return home / 'Library/Application Support/no.kornrom.app/katalog.sqlite'
    base = Path(os.environ.get('XDG_DATA_HOME', home / '.local/share'))
    return base / 'no.kornrom.app/katalog.sqlite'


def backup(source: Path, dest_dir: Path, keep: int = 14, min_hours: int = 24):
    if not source.is_file():
        raise FileNotFoundError(f'Katalog finnes ikke: {source}')
    dest_dir.mkdir(parents=True, exist_ok=True)
    existing = sorted(dest_dir.glob('katalog-auto-*.sqlite'), key=lambda p: p.stat().st_mtime, reverse=True)
    if existing and (dt.datetime.now().timestamp() - existing[0].stat().st_mtime) < min_hours * 3600:
        return ('skipped', existing[0])
    micros = int(dt.datetime.now(dt.timezone.utc).timestamp() * 1_000_000)
    target = dest_dir / f'katalog-auto-{micros}.sqlite'
    fd, tempname = tempfile.mkstemp(prefix='.kornrom-', suffix='.sqlite', dir=dest_dir)
    os.close(fd)
    temp = Path(tempname)
    try:
        src = sqlite3.connect(f'{source.resolve().as_uri()}?mode=ro', uri=True, timeout=10)
        try:
            dst = sqlite3.connect(temp, timeout=10)
            try:
                dst.execute('PRAGMA busy_timeout=5000')
                src.backup(dst)
                dst.execute('PRAGMA journal_mode=DELETE').fetchone()
                rows = [r[0] for r in dst.execute('PRAGMA integrity_check').fetchall()]
                if rows != ['ok']:
                    raise RuntimeError(f"Backup integrity_check: {'; '.join(rows)}")
            finally:
                dst.close()
        finally:
            src.close()
        temp.replace(target)
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
    existing = sorted(dest_dir.glob('katalog-auto-*.sqlite'), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in existing[keep:]:
        old.unlink()
    return ('created', target)


def main():
    ap = argparse.ArgumentParser(description='Kornrom automatisk katalogbackup')
    home = Path.home()
    ap.add_argument('--db', type=Path, default=default_db_path())
    ap.add_argument('--out', type=Path, default=home/'Documents/Kornrom-backup/automatisk')
    ap.add_argument('--keep', type=int, default=14)
    ap.add_argument('--min-hours', type=int, default=24)
    args = ap.parse_args()
    if not 1 <= args.keep <= 365 or not 0 <= args.min_hours <= 8760:
        ap.error('--keep 1..365 og --min-hours 0..8760')
    status, path = backup(args.db.resolve(), args.out.resolve(), args.keep, args.min_hours)
    print(f'{status}: {path}')


if __name__ == '__main__':
    try: main()
    except Exception as exc:
        print(f'FEIL: {exc}', file=sys.stderr)
        sys.exit(1)
