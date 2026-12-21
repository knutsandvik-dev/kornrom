#!/usr/bin/env python3
"""Read-only Kornrom catalog integrity and export-history diagnostics."""
import argparse, json, sqlite3, sys
from contextlib import closing
from pathlib import Path

def inspect(path):
    if not path.is_file():
        return {'ok': False, 'error': 'Katalogen finnes ikke'}
    uri = path.resolve().as_uri() + '?mode=ro'
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=5)) as db:
            check = db.execute('PRAGMA quick_check').fetchone()[0]
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            result = {'ok': check == 'ok', 'quick_check': check, 'tables': len(tables)}
            if 'negative_export_runs' in tables:
                result['export_runs'] = db.execute('SELECT count(*) FROM negative_export_runs').fetchone()[0]
                result['unfinished_runs'] = db.execute("SELECT count(*) FROM negative_export_runs WHERE status='running'").fetchone()[0]
            if 'negative_export_items' in tables:
                result['export_items'] = db.execute('SELECT count(*) FROM negative_export_items').fetchone()[0]
            return result
    except (sqlite3.Error, OSError) as e:
        return {'ok': False, 'error': str(e)}

from kornrom_backup import default_db_path

def main():
    parser=argparse.ArgumentParser(description='Kontroller Kornrom-katalogen uten aa endre den')
    parser.add_argument('--db',type=Path,default=default_db_path())
    args=parser.parse_args()
    result=inspect(args.db)
    print(json.dumps(result,ensure_ascii=False,indent=2))
    return 0 if result['ok'] else 1
if __name__=='__main__':sys.exit(main())
