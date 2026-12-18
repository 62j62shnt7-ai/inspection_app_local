"""Optional browser regression check. Run with Node, Playwright and Chrome installed."""
from collections import Counter
from contextlib import closing
import csv
from datetime import date
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from inspection_app.recovery import configure_backup_folder, restore_master_package
from inspection_app.server import create_server
from inspection_app.store import Store


def seed(root):
    store = Store(root / 'master.db')
    (root / 'copies').mkdir()
    configure_backup_folder(store, str(root / 'copies'))
    year = date.today().year
    with closing(sqlite3.connect(store.db_path)) as conn, conn:
        for n in range(155):
            name = ('Gas scrubber' if n % 6 == 1 else 'Test vessel') + f' {n + 1}'
            inspections = [
                dict(inspection_type='OSI', applicable='Yes',
                     next_inspection_month=f'{year}-{1 + n % 12:02d}'),
                dict(inspection_type='Internal', applicable='Yes',
                     next_inspection_month=None if n < 71 else f'{year + n % 3 - 1}-{1 + (n + 1) % 12:02d}'),
            ]
            data = dict(source_sheet='Vessels & TKs', source_row=n + 3, tag_original=f'V-{100 + n}',
                        location_from='North plant', service_status_original='In service',
                        record_status='Active', inspections=inspections)
            conn.execute('INSERT INTO assets(id,name,family,version,details) VALUES (?,?,?,?,?)',
                         (str(n), name, 'Vessel / tank', n + 1, json.dumps(data)))
    for n, name in enumerate(['Test vessel 1', 'Gas scrubber 2']):
        book = Workbook()
        book.active.append(['Tag', 'Asset name', 'Scope', 'Actual inspection date', 'Completion Status'])
        book.active.append([f'V-{100 + n}', name, 'OSI', f'{year - 1}-01', 'Done'])
        book.save(root / f'batch{n}.xlsx')
        book.close()
    return store


class BrowserWorkflow(unittest.TestCase):
    def test_inspection_workflow(self):
        with tempfile.TemporaryDirectory(prefix='inspection-browser-') as tmp:
            root = Path(tmp)
            with create_server(seed(root)) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')),
                                    str(server.server_port), tmp], check=True, timeout=120)
                finally:
                    server.shutdown()
                    thread.join()
            self.check_reports(root)
            (root / 'restored').mkdir()
            target = Store(root / 'restored' / 'master.db')
            restore_master_package(target, root / 'recovery.zip')
            with closing(sqlite3.connect(target.db_path)) as conn:
                self.assertEqual(conn.execute('SELECT count(*) FROM assets').fetchone()[0], 155)

    def check_reports(self, root):
        with closing(load_workbook(root / 'register.xlsx', read_only=True)) as book:
            ids = [r[0] for r in book['Asset Register'].iter_rows(min_row=6, values_only=True)]
        self.assertEqual(len(ids), 26)
        with (root / 'register.csv').open(encoding='utf-8-sig', newline='') as file:
            self.assertEqual(ids, [row['Asset ID'] for row in csv.DictReader(file)])
        with closing(load_workbook(root / 'annual.xlsx', read_only=True)) as book:
            scheduled = [(row[7], row[2], row[5])
                         for sheet in ['02 - Master Annual Plan', '04 - Earlier Inspections']
                         for row in book[sheet].iter_rows(min_row=6, values_only=True)]
        self.assertEqual(len(set(scheduled)), 211)
        with (root / 'annual.csv').open(encoding='utf-8-sig', newline='') as file:
            rows = list(csv.reader(file))[2:]
            self.assertEqual(Counter(scheduled), Counter(tuple(row[:3]) for row in rows[:rows.index([])]))


if __name__ == '__main__':
    unittest.main()
