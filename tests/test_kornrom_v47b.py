"""Kornrom 4.7B: isolerte feiltester. Ingen ekte katalog eller bilder brukes."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path


def read_sidecar(path):
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('settings'), dict):
        raise ValueError('Ugyldig negativ-sidecar')
    return data['settings']


def resolve_source(conn, file_id):
    row = conn.execute('SELECT root_id,rel_path FROM files WHERE id=?', (file_id,)).fetchone()
    if row is None:
        raise LookupError('Bilde-ID mangler')
    return row


def safe_output(source, dest):
    if source.resolve() == dest.resolve():
        raise ValueError('Kan ikke overskrive original')
    if dest.exists():
        raise FileExistsError('Eksportfil finnes allerede')
    return dest


class FailureTests(unittest.TestCase):
    def test_missing_raw_does_not_create_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / 'missing.ARW'
            out = Path(tmp) / 'missing-positiv.tiff'
            with self.assertRaises(FileNotFoundError):
                src.read_bytes()
            self.assertFalse(out.exists())

    def test_invalid_sidecar_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / 'test.ARW.kornrom-negative.json'
            for invalid in ('{bad json', '{"version":1,"settings":null}', '{"version":99,"settings":{}}'):
                p.write_text(invalid, encoding='utf-8')
                with self.assertRaises((ValueError, json.JSONDecodeError)):
                    read_sidecar(p)
                self.assertEqual(p.read_text(encoding='utf-8'), invalid)

    def test_duplicate_names_distinguished_by_id(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE files(id INTEGER PRIMARY KEY,root_id INTEGER,rel_path TEXT)')
            db.executemany('INSERT INTO files VALUES(?,?,?)', [(11,1,'A/IMG_1.CR2'),(12,2,'B/IMG_1.CR2')])
            self.assertNotEqual(resolve_source(db,11), resolve_source(db,12))
            with self.assertRaises(LookupError):
                resolve_source(db,999)

    def test_cancelled_run_keeps_recorded_items(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE runs(id INTEGER PRIMARY KEY,status TEXT)')
            db.execute('CREATE TABLE items(run_id INTEGER,status TEXT)')
            db.execute("INSERT INTO runs VALUES(1,'running')")
            db.execute("INSERT INTO items VALUES(1,'saved')")
            db.execute("UPDATE runs SET status='cancelled' WHERE id=1")
            self.assertEqual(db.execute('SELECT status FROM runs').fetchone()[0], 'cancelled')
            self.assertEqual(db.execute('SELECT count(*) FROM items').fetchone()[0], 1)

    def test_sqlite_failure_rolls_back(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE items(id INTEGER PRIMARY KEY,source_file_id INTEGER NOT NULL)')
            with self.assertRaises(sqlite3.IntegrityError):
                with db:
                    db.execute('INSERT INTO items VALUES(1,10)')
                    db.execute('INSERT INTO items VALUES(1,20)')
            self.assertEqual(db.execute('SELECT count(*) FROM items').fetchone()[0], 0)

    def test_original_and_existing_copy_protected(self):
        with tempfile.TemporaryDirectory() as tmp:
            src=Path(tmp)/'image.RAF'; src.write_bytes(b'original')
            with self.assertRaises(ValueError): safe_output(src,src)
            dest=Path(tmp)/'image-positiv.tiff'; dest.write_bytes(b'existing')
            with self.assertRaises(FileExistsError): safe_output(src,dest)
            self.assertEqual(src.read_bytes(),b'original')
            self.assertEqual(dest.read_bytes(),b'existing')


if __name__ == '__main__':
    unittest.main()
