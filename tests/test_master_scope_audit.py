"""Original-workbook audit regressions. All workbooks/databases are synthetic."""
from contextlib import closing
from pathlib import Path
import json
import sqlite3
import tempfile
import unittest

from inspection_app import payloads
from inspection_app.annual_excel import _options, planning_records
from inspection_app.import_preflight import coverage_reason, first_import_preflight
from inspection_app.imports import apply_import, preview_import
from inspection_app.quality import assess_readiness, scan_quality
from inspection_app.register import read_summaries, matches_summary
from inspection_app.store import Store
from inspection_app.validation import validate_record
from test_legacy_import import flowlines


class MasterScopeTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root=Path(self.directory.name)
        self.path=root/'original.xlsx'
        self.store=Store(root/'plan.db')

    def preview(self,last,nxt,name='Rental flowline',service='Rental'):
        flowlines(self.path,[[name,service,'Oil',None,None,None,None,None,last,nxt]],reference=False)
        result=preview_import(self.store,self.path)
        self.assertFalse(result['errors'],result['errors'])
        return result

    def apply(self,preview):
        apply_import(self.store,preview['token'])
        return self.store.get_asset('A09-0004')

    def manual(self,asset,value):
        asset['inspections'][0]['applicable']=value
        return self.store.save_asset(asset['id'],{'inspections':asset['inspections']},asset['version'])

    def test_literal_only_not_ownership_or_temporary_service_status(self):
        for last,nxt in [(' Out  OF scope ', '2034-01'),('2024-05','OUT OF SCOPE')]:
            p=self.preview(last,nxt)
            if 'first_import_audit' in p:self.assertEqual(p['first_import_audit']['assets_with_blockers'],1)
            asset=self.apply(p); i=asset['inspections'][0]
            self.assertEqual((i['applicable'],i['last_original'],i['next_original']),('Review',last,nxt))
            self.assertTrue(any(f['rule_id']=='scope-decision' for f in validate_record(asset)))
            self.assertNotIn(asset['id'],assess_readiness(self.store)['eligible'])
            with closing(sqlite3.connect(self.store.db_path)) as conn:
                summary=read_summaries(conn)[0]
            self.assertTrue(matches_summary(summary,{'due':'attention'}))
            scheduled,overdue,unresolved,_=planning_records([summary],_options({'year':2034,'reference_month':'2034-10'}))
            self.assertFalse(scheduled or overdue)
            self.assertEqual([(r[10],r[11]) for r in unresolved],[('Review','Scope decision required (not scheduled)')])
        self.assertEqual(self.apply(self.preview('Never','OOS'))['inspections'][0]['applicable'],'Yes')
        self.assertEqual(self.apply(self.preview('N/A','Not applicable'))['inspections'][0]['applicable'],'No')

    def test_scope_confirmation_and_changed_source_conflict(self):
        asset=self.apply(self.preview('Out of Scope','Out of Scope'))
        asset=self.manual(asset,'Yes')
        self.assertTrue(any(f['rule_id']=='missing-schedule' for f in validate_record(asset)))
        p=self.preview('Out of Scope','Out of Scope')
        change=next(c for c in p['comparison'][0]['changes'] if c['field']=='OSI Applicable')
        self.assertEqual((change['current'],change['incoming'],change['previous_source'],change['disposition'],change['review']),('Yes','Review','Review','keep_owner_scope',False))
        self.assertEqual(self.apply(p)['inspections'][0]['applicable'],'Yes')
        # Even after the source agrees once, a later contradiction does not erase the owner decision.
        self.assertEqual(self.apply(self.preview('2024-01','2034-01'))['inspections'][0]['applicable'],'Yes')
        p=self.preview('N/A','N/A')
        self.assertTrue(next(c for c in p['comparison'][0]['changes'] if c['field']=='OSI Applicable')['review'])
        self.assertEqual(self.apply(p)['inspections'][0]['applicable'],'Yes')
        self.assertTrue(any(i['rule_id']=='incoming-difference' and i['field'].endswith('.applicable') and i['severity']=='blocking' for i in scan_quality(self.store)['issues']))

    def test_unverified_pre_marker_master_override_survives_unchanged_source(self):
        asset=self.apply(self.preview('2024-01','2034-01'))
        # Faithful prior-version fixture: an ordinary edit had no provenance marker.
        with closing(sqlite3.connect(self.store.db_path)) as c,c:
            d=json.loads(c.execute('SELECT details FROM assets WHERE id=?',(asset['id'],)).fetchone()[0])
            d['inspections'][0]['applicable']='No'
            c.execute('UPDATE assets SET details=? WHERE id=?',(json.dumps(d),asset['id']))
        p=self.preview('2024-01','2034-01')
        self.assertTrue(any(c.get('disposition')=='keep_owner_scope' for c in p['comparison'][0]['changes']))
        self.assertEqual(self.apply(p)['inspections'][0]['applicable'],'No')
        with closing(sqlite3.connect(self.store.db_path)) as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM field_verifications').fetchone()[0],0)

    def legacy_scope_fixture(self):
        asset=self.apply(self.preview('Out of Scope','Out of Scope'))
        with closing(sqlite3.connect(self.store.db_path)) as c,c:
            d=json.loads(c.execute('SELECT details FROM assets WHERE id=?',(asset['id'],)).fetchone()[0])
            src=payloads.loads(c.execute('SELECT contents FROM source_baselines WHERE asset_id=?',(asset['id'],)).fetchone()[0])
            for obj in (d,src):obj['inspections'][0]['applicable']='Yes'
            c.execute('UPDATE source_baselines SET contents=? WHERE asset_id=?',(payloads.dumps(src),asset['id']))
            c.execute('UPDATE assets SET details=? WHERE id=?',(json.dumps(d),asset['id']))
        return asset['id']

    def test_upgrade_holds_an_existing_auto_yes_without_mutating_stored_asset(self):
        aid=self.legacy_scope_fixture()
        def saved():
            with closing(sqlite3.connect(self.store.db_path)) as c:
                return c.execute('SELECT version,details FROM assets WHERE id=?',(aid,)).fetchone()
        before=saved();effective=self.store.get_asset(aid)
        self.assertEqual(effective['inspections'][0]['applicable'],'Review')
        self.assertNotIn(aid,assess_readiness(self.store)['eligible'])
        self.assertEqual(before,saved())
        # Confirming Yes must not require a toggle through No to record the decision.
        asset=self.manual(effective,'Yes')
        self.assertEqual(asset['inspections'][0]['applicable'],'Yes')
        self.assertEqual(self.apply(self.preview('Out of Scope','Out of Scope'))['inspections'][0]['applicable'],'Yes')

    def test_upgrade_preserves_documented_verified_yes(self):
        aid=self.legacy_scope_fixture()
        # Prior-version verification fingerprint covered family and saved Yes value.
        from inspection_app.quality import field_fingerprint
        with closing(sqlite3.connect(self.store.db_path)) as c,c:
            name,family,d=c.execute('SELECT name,family,details FROM assets WHERE id=?',(aid,)).fetchone()
            a={'id':aid,'name':name,'family':family,**json.loads(d)}
            key='inspections.OSI.applicable'
            c.execute('INSERT INTO field_verifications(asset_id,field,fingerprint,evidence,actor,verified_at,rules_version,revision) VALUES (?,?,?,?,?,?,?,?)',(aid,key,field_fingerprint(a,key),'owner evidence','Owner','2026-01-01','2',1))
        self.assertEqual(self.store.get_asset(aid)['inspections'][0]['applicable'],'Yes')
        self.assertEqual(self.apply(self.preview('Out of Scope','Out of Scope'))['inspections'][0]['applicable'],'Yes')

    def test_preflight_cross_row_identifiers_and_advisory_coverage(self):
        rows=[dict(asset_id=str(i),asset_description='Asset '+str(i),asset_family='Flowline',tag_original='Shared',record_status='Active') for i in (1,2)]
        data={'Assets':rows,'Source Cells':[],'Field Map':[],'Review Items':[],'Inspection Plan':[dict(asset_id=r['asset_id'],inspection_type='OSI',applicable='No') for r in rows]}
        audit=first_import_preflight(data,{'sheet_summary':[]})
        self.assertEqual(audit['assets_with_blockers'],2)
        self.assertEqual(audit['blocking_findings'],{'identity-collision':2})
        self.assertIn('duplicate choices',audit['readiness_note'])
        for col,val,key in [('B','10','sequence_only'),('C','2 Diesel Tanks','possible_equipment'),('C','Note: listed in another tab','note_or_reference'),('F','unexplained','unclassified')]:
            self.assertEqual(coverage_reason([{'source_cell':col+'17','original_value':val}])[1],key)
