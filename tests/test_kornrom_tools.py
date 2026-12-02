import sqlite3, tempfile, unittest, json
from contextlib import closing
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from kornrom_health import inspect
from kornrom_backup import backup
from kornrom_sidecar_check import check

class TestTools(unittest.TestCase):
    def test_health_and_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); db=root/'catalog.sqlite'
            with closing(sqlite3.connect(db)) as c:
                c.execute('create table negative_export_runs(id integer, status text)')
                c.execute("insert into negative_export_runs values(1,'completed')")
                c.commit()
            self.assertEqual(inspect(db)['export_runs'],1)
            dest=backup(db,root/'backups')
            self.assertEqual(inspect(dest)['export_runs'],1)
            self.assertNotEqual(dest,db)
    def test_sidecar_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Path(tmp)/'a.ARW.kornrom-negative.json'
            f.write_text(json.dumps({'version':1,'settings':{'exposure':0.5}}))
            self.assertIsNone(check(f))
            f.write_text('{invalid')
            self.assertIsNotNone(check(f))
    def test_missing_catalog(self):
        self.assertFalse(inspect(Path('/unlikely/kornrom/missing.sqlite'))['ok'])
if __name__=='__main__':unittest.main()
