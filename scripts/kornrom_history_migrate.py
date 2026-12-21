#!/usr/bin/env python3
"""Kornrom v4.7A-1: additive export-history schema migration.
Never guesses IDs or paths for historical rows.
"""
import argparse
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from kornrom_backup import backup as create_backup, default_db_path

COLUMNS = {
    'source_file_id': 'INTEGER',
    'source_full_path': 'TEXT',
    'source_root_id': 'INTEGER',
    'source_rel_path': 'TEXT',
    'source_size': 'INTEGER',
    'source_mtime': 'INTEGER',
    'settings_sha256': 'TEXT',
}

def migrate(db_path: Path, dry_run: bool = True):
    if not db_path.is_file():
        raise FileNotFoundError(f'Katalog ikke funnet: {db_path}')
    with closing(sqlite3.connect(db_path.resolve().as_uri() + '?mode=ro', uri=True)) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if 'negative_export_items' not in tables or 'files' not in tables:
            raise ValueError('Forventede tabeller files og negative_export_items mangler')
        if conn.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('Databasen bestod ikke quick_check')
        existing = {row[1] for row in conn.execute('PRAGMA table_info(negative_export_items)')}
        needed = {name: typ for name, typ in COLUMNS.items() if name not in existing}
        count_before = conn.execute('SELECT COUNT(*) FROM negative_export_items').fetchone()[0]
    if dry_run:
        return {'dry_run': True, 'new_columns': list(needed), 'existing_rows': count_before, 'backup_path': None}
    backup_path = create_backup(db_path, db_path.resolve().parent / 'migration-backups')
    with closing(sqlite3.connect(db_path, timeout=10, isolation_level=None)) as conn:
        conn.execute('PRAGMA busy_timeout=5000')
        conn.execute('BEGIN IMMEDIATE')
        try:
            current = {row[1] for row in conn.execute('PRAGMA table_info(negative_export_items)')}
            for name, typ in COLUMNS.items():
                if name not in current:
                    conn.execute(f'ALTER TABLE negative_export_items ADD COLUMN {name} {typ}')
            conn.execute('CREATE INDEX IF NOT EXISTS idx_neg_export_source_id ON negative_export_items(source_file_id)')
            count_after = conn.execute('SELECT COUNT(*) FROM negative_export_items').fetchone()[0]
            if count_after != count_before:
                raise RuntimeError('Historiske rader endret under migrering')
            conn.execute('COMMIT')
        except Exception:
            conn.execute('ROLLBACK')
            raise
    return {'dry_run': False, 'new_columns': list(needed), 'existing_rows': count_before, 'backup_path': str(backup_path)}

def main():
    p = argparse.ArgumentParser(description='Additiv migrering av eksporthistorikk')
    p.add_argument('--db', type=Path, default=default_db_path())
    p.add_argument('--apply', action='store_true', help='Utfør migrering (standard er kun forhåndsvisning)')
    args = p.parse_args()
    try:
        result = migrate(args.db, dry_run=not args.apply)
        print(('FORHÅNDSVISNING' if result['dry_run'] else 'MIGRERING UTFØRT') + ':')
        if result.get('backup_path'):
            print('Sikkerhetskopi opprettet:', result['backup_path'])
        print('Nye kolonner:', ', '.join(result['new_columns']) or 'ingen')
        print('Historiske rader bevart:', result['existing_rows'])
        return 0
    except Exception as e:
        print('AVBRUTT:', e, file=sys.stderr)
        return 1
if __name__ == '__main__':
    sys.exit(main())
