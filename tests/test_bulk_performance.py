"""Bulk work should scale with selections without changing engineering decisions."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from inspection_app import quality, payloads
from inspection_app.store import Store


class BulkScaleTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(Path(folder.name) / 'master.db')

    def test_sparse_selection_does_not_materialize_unrelated_assets(self):
        with closing(sqlite3.connect(self.store.db_path)) as conn, conn:
            conn.executemany("INSERT INTO assets(id,name,family,version,details) VALUES (?,?,?,?,'{}')",
                             ((str(i),f'Vessel {i}','Vessel / tank',i+1) for i in range(1200)))
        # Exceeds one parameter chunk, with an intentionally unsorted selection.
        ids = [str(i) for i in reversed(range(0,1200,2))]
        with patch.object(quality,'effective_scope',wraps=quality.effective_scope) as scope:
            preview = quality.preview_bulk_correction(self.store,ids,{'field':'plant','operation':'set','value':'North'})
        self.assertEqual(scope.call_count,len(ids))
        self.assertEqual([c['asset_id'] for c in preview['changes']],ids)

    def test_tag_change_invalidates_old_and_new_collision_groups_only(self):
        with closing(sqlite3.connect(self.store.db_path)) as conn, conn:
            for i, tag in enumerate(['Tag-A', ' tag-a ', 'Tag-B', 'TAG-B', 'Tag-C', 'TAG-C']):
                details = {'tag_original':tag,'asset_number_original':str(i),
                           'source_cells':[{'source_cell':f'A{i+2}','original_value':tag}]}
                conn.execute('INSERT INTO assets(id,name,family,version,details) VALUES (?,?,?,?,?)',
                             (str(i),f'Vessel {i}','Vessel / tank',i+1,json.dumps(details)))
        # Create genuine, individually verified engineering dispositions in all three groups.
        for i in range(6):
            asset=self.store.get_asset(str(i))
            quality.verify_fields(self.store,str(i),asset['version'],['identity'],'Field drawing D-1')
        report=quality.scan_quality(self.store)
        issues={i['asset_id']:i['issue_id'] for i in report['issues'] if i['rule_id']=='identity-collision'}
        self.assertEqual(len(issues),6)
        for issue_id in issues.values():
            report = quality.resolve_issue(self.store,issue_id,report['revision'],'accepted_exception','Separate equipment per D-1')
        p=quality.preview_bulk_correction(self.store,['0'],{'field':'tag_original','operation':'set','value':'tag-b'})
        result=quality.apply_bulk_correction(self.store,p['preview_id'],p['revision'],'Tag plate checked')
        self.assertTrue(Path(result['backup']).is_file())
        with closing(sqlite3.connect(self.store.db_path)) as conn:
            states=dict(conn.execute('SELECT issue_id,state FROM quality_issues'))
            self.assertEqual([states[issues[str(i)]] for i in range(6)],
                             ['superseded']*4+['accepted_exception']*2)
            before,after=conn.execute("SELECT before_json,after_json FROM correction_events WHERE origin='bulk'").fetchone()
            before,after=map(payloads.loads,(before,after))
            self.assertEqual(before['tag_original'],'Tag-A')
            self.assertEqual(after,{**before,'tag_original':'tag-b'})
            self.assertEqual(after['source_cells'],[{'source_cell':'A2','original_value':'Tag-A'}])
        quality.revert_bulk_correction(self.store,p['preview_id'],'Restore reviewed entry')
        # Restoring the text does not revive prior evidence: the changed groups must be reviewed anew.
        report=quality.scan_quality(self.store)
        states={i['asset_id']:i['state'] for i in report['issues'] if i['rule_id']=='identity-collision'}
        self.assertEqual([states[str(i)] for i in range(6)],['open']*4+['accepted_exception']*2)
