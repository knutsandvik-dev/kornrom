import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from kornrom_history_migrate import migrate, COLUMNS

class HistoryMigrationTests(unittest.TestCase):
    def test_additive_and_idempotent(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'katalog.sqlite'
            with closing(sqlite3.connect(path)) as db:
                db.execute('CREATE TABLE files(id INTEGER PRIMARY KEY, root_id INTEGER, rel_path TEXT, file_name TEXT)')
                db.execute('CREATE TABLE negative_export_items(id INTEGER PRIMARY KEY, run_id INTEGER, source_path TEXT, output_path TEXT, status TEXT, error TEXT, width INTEGER, height INTEGER, bit_depth INTEGER)')
                db.execute("INSERT INTO negative_export_items(id,run_id,source_path,status) VALUES(1,1,'IMG_0001.ARW','saved')")
                db.commit()
            preview = migrate(path)
            self.assertTrue(preview['dry_run'])
            self.assertEqual(set(preview['new_columns']), set(COLUMNS))
            self.assertEqual(migrate(path, dry_run=False)['existing_rows'], 1)
            self.assertEqual(migrate(path, dry_run=False)['new_columns'], [])
            with closing(sqlite3.connect(path)) as db:
                cols = {row[1] for row in db.execute('PRAGMA table_info(negative_export_items)')}
                self.assertTrue(set(COLUMNS).issubset(cols))
                self.assertEqual(db.execute('SELECT source_path FROM negative_export_items').fetchone()[0], 'IMG_0001.ARW')
                self.assertIsNone(db.execute('SELECT source_file_id FROM negative_export_items').fetchone()[0])
    def test_missing_db_does_not_create(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'missing.sqlite'
            with self.assertRaises(FileNotFoundError): migrate(path, dry_run=False)
            self.assertFalse(path.exists())
if __name__ == '__main__': unittest.main()
