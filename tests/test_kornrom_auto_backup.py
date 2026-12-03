import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from kornrom_auto_backup import backup

class BackupTests(unittest.TestCase):
    def test_create_verify_and_skip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); db=root/'katalog.sqlite'; out=root/'backups'
            conn=sqlite3.connect(db)
            try:
                conn.execute('CREATE TABLE photos (id INTEGER PRIMARY KEY, name TEXT)')
                conn.execute("INSERT INTO photos(name) VALUES ('frame.ARW')")
                conn.commit()
                status, saved=backup(db,out,min_hours=24)
                self.assertEqual(status,'created')
                check = sqlite3.connect(saved)
                try:
                    self.assertEqual(check.execute('SELECT name FROM photos').fetchone()[0],'frame.ARW')
                    self.assertEqual(check.execute('PRAGMA integrity_check').fetchone()[0],'ok')
                finally:
                    check.close()
                status,_=backup(db,out,min_hours=24)
                self.assertEqual(status,'skipped')
            finally:conn.close()
    def test_missing_db(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            with self.assertRaises(FileNotFoundError):backup(root/'missing.sqlite',root/'backups')
            self.assertFalse((root/'backups').exists())

if __name__=='__main__':unittest.main()
