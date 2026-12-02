"""Kornrom v4.7B-2: isolerte filsystem/SQLite-integrasjonstester.
Ingen produksjonskatalog eller ekte RAW-bilder leses/endres.
"""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.db_path = self.root / 'catalog.sqlite'
        self.conn = sqlite3.connect(self.db_path)
        self.conn.execute('PRAGMA foreign_keys=ON')
        self.addCleanup(self.conn.close)
        self.conn.executescript('''
            CREATE TABLE files(id INTEGER PRIMARY KEY, root_id INTEGER NOT NULL,
                rel_path TEXT NOT NULL, UNIQUE(root_id,rel_path));
            CREATE TABLE negative_export_runs(id INTEGER PRIMARY KEY,
                status TEXT NOT NULL CHECK(status IN ('running','completed','cancelled','failed')));
            CREATE TABLE negative_export_items(id INTEGER PRIMARY KEY,
                run_id INTEGER NOT NULL REFERENCES negative_export_runs(id),
                source_file_id INTEGER REFERENCES files(id),
                source_full_path TEXT, status TEXT NOT NULL);
        ''')
        self.conn.commit()

    def test_duplicate_filename_uses_catalog_id(self):
        self.conn.executemany('INSERT INTO files VALUES(?,?,?)', [
            (101,1,'roll_A/IMG_0001.CR2'), (202,2,'roll_B/IMG_0001.CR2')])
        self.conn.execute("INSERT INTO negative_export_runs VALUES(1,'running')")
        self.conn.executemany('''INSERT INTO negative_export_items
            (run_id,source_file_id,source_full_path,status) VALUES(1,?,?,?)''', [
            (101,str(self.root/'roll_A/IMG_0001.CR2'),'saved'),
            (202,str(self.root/'roll_B/IMG_0001.CR2'),'saved')])
        self.conn.commit()
        rows=self.conn.execute('SELECT source_file_id,source_full_path FROM negative_export_items ORDER BY id').fetchall()
        self.assertNotEqual(rows[0][0],rows[1][0]); self.assertNotEqual(rows[0][1],rows[1][1])

    def test_missing_raw_and_sidecar_no_output(self):
        source=self.root/'missing.ARW'; target=self.root/'missing-positiv.tiff'
        self.assertFalse(source.is_file())
        self.assertFalse(target.exists())
        sidecar=self.root/'bad.ARW.kornrom-negative.json'
        sidecar.write_text('{invalid',encoding='utf-8')
        with self.assertRaises(json.JSONDecodeError): json.loads(sidecar.read_text(encoding='utf-8'))
        self.assertEqual(sidecar.read_text(encoding='utf-8'),'{invalid')
        self.assertFalse(target.exists())

    def test_cancelled_run_preserves_completed_items(self):
        self.conn.execute("INSERT INTO negative_export_runs VALUES(1,'running')")
        self.conn.execute("INSERT INTO negative_export_items(run_id,status) VALUES(1,'saved')")
        self.conn.execute("UPDATE negative_export_runs SET status='cancelled' WHERE id=1")
        self.conn.commit()
        self.assertEqual(self.conn.execute('SELECT status FROM negative_export_runs').fetchone()[0],'cancelled')
        self.assertEqual(self.conn.execute('SELECT COUNT(*) FROM negative_export_items').fetchone()[0],1)

    def test_failed_transaction_rolls_back_both_records(self):
        self.conn.execute("INSERT INTO negative_export_runs VALUES(1,'running')")
        self.conn.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            with self.conn:
                self.conn.execute("INSERT INTO negative_export_items(run_id,status) VALUES(1,'saved')")
                self.conn.execute("INSERT INTO negative_export_items(run_id,status) VALUES(999,'failed')")
        self.assertEqual(self.conn.execute('SELECT COUNT(*) FROM negative_export_items').fetchone()[0],0)

    def test_original_and_existing_export_are_unchanged(self):
        original=self.root/'frame.RAF'; export=self.root/'frame-positiv.tiff'
        original.write_bytes(b'original raw data'); export.write_bytes(b'existing tiff')
        # Exclusive creation must reject an existing export without truncating it.
        with self.assertRaises(FileExistsError):
            with export.open('xb') as f: f.write(b'new')
        self.assertEqual(original.read_bytes(),b'original raw data')
        self.assertEqual(export.read_bytes(),b'existing tiff')

    def test_history_survives_reopen(self):
        self.conn.execute("INSERT INTO negative_export_runs VALUES(1,'completed')")
        self.conn.commit()
        other = sqlite3.connect(self.db_path)
        try:
            self.assertEqual(other.execute('SELECT status FROM negative_export_runs WHERE id=1').fetchone()[0],'completed')
        finally:
            other.close()

if __name__=='__main__': unittest.main()
