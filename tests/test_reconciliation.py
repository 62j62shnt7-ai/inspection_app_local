from contextlib import closing
import tempfile
import unittest
from pathlib import Path
from openpyxl import Workbook
from inspection_app.reconciliation import reconcile_workbook
from inspection_app.store import Store


def completed_source(asset, actual, due=None, scope='OSI', **extras):
    return {'sheet': 'Completed inspections', 'row': 2, 'scope': scope,
            'identifier': asset['id'], 'identifier_kind': 'id', 'last_date_role': 'actual',
            'last_original': actual, 'next_original': due,
            'completion_evidence': [{'column': 'UT Progress', 'value': 'Done'}], **extras}


def preview_source(row):
    return {**row, 'sheet': row['source_sheet'], 'scope_shared_range': row['merged_source'].get('scope')}

class ReconciliationTests(unittest.TestCase):
    def test_matching_ambiguity_and_month_precision(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            a = store.save_asset(None, {'name':'Tank One','family':'Tank','asset_number_original':'TK-100','inspections':[{'inspection_type':'Internal','applicable':'Yes','next_inspection_month':'2026-03'}]}, None)
            store.save_asset(None, {'name':'Other','family':'Tank','tag_original':'DUP'}, None)
            store.save_asset(None, {'name':'Third','family':'Tank','tag_original':'DUP'}, None)
            book = Workbook(); sheet = book.active; sheet.title = 'Full Inspection Plan'
            sheet.append(['Plan']); sheet.append(['Category','Package# for Piping Or Asset# for vessels & TKs','Item','Last Insp Date','Planned Insp Date','Next Inspection Category'])
            sheet.append(['Tank','TK-100','Tank One',None,'2026-06','Internal'])
            sheet.append(['Tank','DUP','Unknown',None,'2026','OSI'])
            path = Path(directory) / 'plan.xlsx'; book.save(path)
            result = reconcile_workbook(store, path)
            self.assertEqual(result['rows'][0]['candidates'][0]['id'], a['id'])
            self.assertEqual(result['rows'][0]['candidates'][0]['evidence'], 'Exact asset number')
            self.assertEqual(result['rows'][0]['planned_month'], '2026-06')
            self.assertIsNone(result['rows'][1]['planned_month'])
            self.assertEqual(len(result['rows'][1]['candidates']), 2)
            self.assertTrue(result['rows'][1]['ambiguous'])

    def test_index_keeps_identifier_precedence_and_all_exact_name_ties(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            a = store.save_asset(None, {'name': 'Compressor Outlet Alpha', 'family': 'Piping',
                                        'asset_number_original': 'F-42', 'tag_original': 'F 42'}, None)
            b = store.save_asset(None, {'name': 'Compressor Outlet Alpha', 'family': 'Piping',
                                        'pack_original': 'F42'}, None)
            store.save_asset(None, {'name': 'Compressor Outlet Beta', 'family': 'Piping'}, None)
            book = Workbook()
            sheet = book.active
            sheet.append(['Asset Number', 'Description', 'Inspection Type', 'Last Inspection Date'])
            for key in ['F42', 'not-found', 'different-key']:
                sheet.append([key, 'Compressor Outlet Alpha', 'OSI', '2026-04'])
            path = Path(directory) / 'plan.xlsx'
            book.save(path)
            rows = reconcile_workbook(store, path)['rows']
            self.assertEqual({x['id']: x['evidence'] for x in rows[0]['candidates']},
                             {a['id']: 'Exact asset number', b['id']: 'Exact package'})
            self.assertTrue(all(row['ambiguous'] for row in rows))
            self.assertEqual(rows[1]['candidates'], rows[2]['candidates'])
            self.assertEqual([x['id'] for x in rows[1]['candidates']], sorted([a['id'], b['id']]))
            self.assertTrue(all(x['evidence'] == 'Exact description' for x in rows[1]['candidates']))

    def test_flowline_code_suggestions_keep_sizes_and_services_for_manual_review(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            gas = store.save_asset(None, {'name': 'HAWK-03', 'family': 'Flowline'}, None)
            oil = store.save_asset(None, {'name': 'HAWK-3', 'family': 'Flowline'}, None)
            store.save_asset(None, {'name': 'HAWK-03', 'family': 'Tank'}, None)
            wsw = store.save_asset(None, {'name': 'MEGHAR-12 WSW', 'family': 'Flowline'}, None)
            book = Workbook()
            sheet = book.active
            sheet.append(['Asset Number', 'Description', 'Inspection Type', 'Last Inspection Date'])
            for name in ['HAWK-03', 'MEGHAR-12 (6" FLOW LINE)', 'MEGHAR-12 (4" FLOW LINE)', 'AG-99 TO HAWK#3 HEADER']:
                sheet.append(['', name, 'UT + VT', '2026-04'])
            path = Path(directory) / 'plan.xlsx'
            book.save(path)
            rows = reconcile_workbook(store, path)['rows']
            self.assertEqual({x['id'] for x in rows[0]['candidates']}, {gas['id'], oil['id']})
            self.assertTrue(rows[0]['ambiguous'])
            for row in rows[1:3]:
                self.assertEqual([x['id'] for x in row['candidates']], [wsw['id']])
                self.assertTrue(row['candidates'][0]['evidence'].startswith('Review well-code match'))
                self.assertIsNone(row['inspection_type'])
            self.assertFalse(any(x['evidence'].startswith('Review well-code') for x in rows[3]['candidates']))

    def test_trunk_header_letter_ranks_a_review_candidate_ahead_of_wrong_letter(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            right = store.save_asset(None, {'name': 'Trunk line from header C at SAG MFD to ARD MFD', 'family': 'Trunkline'}, None)
            wrong = store.save_asset(None, {'name': 'Trunk line from SAG-MFD to ARD MFD - Header B', 'family': 'Trunkline'}, None)
            book = Workbook()
            sheet = book.active
            sheet.append(['Asset Number', 'Description', 'Inspection Type', 'Last Inspection Date'])
            sheet.append(['', '6-inch Trunk line from SAG-MFD to ARD MFD - Header C', 'OSI', '2026-04'])
            path = Path(directory) / 'plan.xlsx'
            book.save(path)
            row = reconcile_workbook(store, path)['rows'][0]
            self.assertEqual([x['id'] for x in row['candidates']], [right['id'], wrong['id']])
            self.assertIn('letter differs', row['candidates'][1]['evidence'])
            self.assertTrue(row['ambiguous'])

    def test_fuzzy_review_uses_clear_size_and_ignores_compound_diameter(self):
        from inspection_app.reconciliation import description_hints
        self.assertEqual(description_hints('6-inch recycle oil line')[-1], '6.0')
        self.assertEqual(description_hints('6 x 4" reducer')[-1], '')
        self.assertEqual(description_hints('6" x 4" reducer')[-1], '')
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            right = store.save_asset(None, {'name': "01=6'' recycle oil treatment line", 'family': 'Piping'}, None)
            wrong = store.save_asset(None, {'name': "02=8'' recycle oil treatment line", 'family': 'Piping'}, None)
            book = Workbook()
            sheet = book.active
            sheet.append(['Asset Number', 'Description', 'Inspection Type', 'Last Inspection Date'])
            sheet.append(['', "02=6'' recycle oil treatment line - section", 'OSI', '2026-04'])
            path = Path(directory) / 'plan.xlsx'
            book.save(path)
            row = reconcile_workbook(store, path)['rows'][0]
            self.assertEqual([x['id'] for x in row['candidates']], [right['id'], wrong['id']])
            self.assertIn('size differs', row['candidates'][1]['evidence'])

    def test_wrong_workbook_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            book = Workbook(); path = Path(directory) / 'wrong.xlsx'; book.save(path)
            with self.assertRaises(ValueError): reconcile_workbook(Store(Path(directory) / 'db'), path)

    def test_apply_selected_updates_is_atomic_and_backed_up(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            asset = store.save_asset(None, {'name':'Vessel','family':'Vessel','inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2020-01','next_inspection_month':'2027-01'}]}, None)
            update = {'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'last_inspection_month':'2025-03','next_inspection_month':'2028-09','service_status_original':'Out of service','remark':'Reviewed scope'}}
            update['source']=completed_source(asset, '2025-03', '2028-09')
            result = apply_reconciliation(store, [update])
            changed = store.get_asset(asset['id'])
            self.assertEqual(changed['inspections'][0]['next_inspection_month'], '2028-09')
            self.assertEqual(changed['service_status_original'], 'Out of service')
            self.assertEqual(changed['notes'][0]['note_text'], 'Reviewed scope')
            from inspection_app.backups import restore_backup
            restored = Store(Path(directory)/'restored.db')
            restore_backup(restored, result['backup'])
            self.assertEqual(restored.get_asset(asset['id'])['inspections'][0]['next_inspection_month'], '2027-01')
            with self.assertRaises(ValueError): apply_reconciliation(store, [update])
            self.assertEqual(store.get_asset(asset['id'])['version'], changed['version'])

    def test_conflicts_and_invalid_inspections_do_not_modify_any_asset(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            a = store.save_asset(None, {'name':'Vessel','family':'Vessel','inspections':[{'inspection_type':'OSI','applicable':'Yes'}]}, None)
            b = store.save_asset(None, {'name':'Line','family':'Flowline','inspections':[{'inspection_type':'OSI','applicable':'Yes'}]}, None)
            updates = [{'asset_id':a['id'],'version':a['version'],'inspection_type':'OSI','fields':{'next_inspection_month':'2026-01'}},{'asset_id':b['id'],'version':b['version'],'inspection_type':'Internal','fields':{'next_inspection_month':'2026-01'}}]
            updates[0]['source']=completed_source(a, '2025-09', '2026-01')
            updates[1]['source']=completed_source(b, '2025-09', '2026-01', scope='Internal')
            with self.assertRaises(ValueError): apply_reconciliation(store, updates)
            self.assertEqual(store.get_asset(a['id']), a)

    def test_invalid_plan_releases_underlying_file_before_cleanup(self):
        from unittest.mock import patch
        import openpyxl
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'invalid-plan.xlsx'
            book = openpyxl.Workbook()
            for _ in range(20): book.active.append(['Not a plan'])
            book.save(path)
            handles = []
            original = openpyxl.load_workbook
            def load(*args, **kwargs):
                workbook = original(*args, **kwargs)
                handles.append(workbook._archive.fp)
                return workbook
            with patch('inspection_app.reconciliation.openpyxl.load_workbook', load):
                try:
                    reconcile_workbook(Store(root / 'plan.db'), path)
                except ValueError:
                    self.assertTrue(handles[0].closed, 'Rejected plan must release its Windows file handle')
                else:
                    self.fail('Invalid plan should be rejected')

    def test_completed_ut_batch_reads_actual_and_next_dates_without_using_planned(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            assets = [store.save_asset(None, {'name':name,'family':'Vessel','tag_original':name,'inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2020-01','next_inspection_month':'2026-01'}]}, None) for name in ('V1','V2')]
            book = Workbook(); sheet = book.active
            sheet.append(['Tag','Asset name','Inspection type','Actual inspection date','Next due date','Planned date'])
            for name in ('V1','V2'): sheet.append([name,name,'OSI','2026-09-14','2028-09','2026-06'])
            path=Path(directory)/'results.xlsx';book.save(path)
            result=reconcile_workbook(store,path)
            self.assertEqual(len(result['rows']),2)
            updates=[]
            for row,asset in zip(result['rows'],assets):
                self.assertEqual(row['last_month'],'2026-09')
                self.assertEqual(row['next_month'],'2028-09')
                self.assertEqual(row['planned_month'],'2026-06')
                self.assertEqual(store.get_asset(asset['id']),asset)
                updates.append({'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'last_inspection_month':row['last_month'],'next_inspection_month':row['next_month']},'source':{**preview_source(row),'completion_evidence':[{'column':'ut progress','value':'Done'}]}})
            applied=apply_reconciliation(store,updates)
            self.assertEqual(applied['updated'],2)
            self.assertEqual(len(applied['versions']),2)
            for asset in assets:
                current=store.get_asset(asset['id'])
                self.assertEqual(current['inspections'][0]['next_inspection_month'],'2028-09')
            # Re-uploading identical results does not create correction events or revisions.
            for update in updates:update['version']=applied['versions'][update['asset_id']]
            self.assertEqual(apply_reconciliation(store,updates)['updated'],0)

    def test_actual_completion_takes_priority_over_previous_last_date(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=Store(root/'db.sqlite')
            book=Workbook();sheet=book.active
            sheet.append(['Tag','Inspection type','Last inspection date','Actual completion date','Next due date'])
            sheet.append(['V1','UT','2020-01','2026-09','2028-09'])
            path=root/'ut.xlsx';book.save(path)
            row=reconcile_workbook(store,path)['rows'][0]
            self.assertEqual(row['last_month'],'2026-09')
            self.assertEqual(row['next_month'],'2028-09')
            # UT is a method, not evidence of OSI versus Internal scope.
            self.assertIsNone(row['inspection_type'])

    def test_completion_status_requires_explicit_consistent_done_evidence(self):
        from inspection_app.reconciliation import completion_status
        for value in ('Done', 'Completed', 'Complete', '100%'):
            self.assertEqual(completion_status([{'column':'ut progress','value':value}]),'done')
        for value in ('Not done', 'Pending', 'In progress', 'No'):
            self.assertEqual(completion_status([{'column':'ut progress','value':value}]),'not_done')
        self.assertEqual(completion_status([{'column':'ut completed','value':'Yes'}]),'done')
        self.assertEqual(completion_status([{'column':'ut progress','value':'Yes'}]),'unknown')
        self.assertEqual(completion_status([]),'unknown')
        self.assertEqual(completion_status([{'column':'report issued','value':'Done'}]),'unknown')
        self.assertEqual(completion_status([{'column':'ut status','value':'Done'},{'column':'ut progress','value':'In progress'}]),'not_done')

    def test_workbook_done_flag_controls_atomic_date_application(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=Store(root/'db.sqlite')
            assets=[store.save_asset(None,{'name':name,'family':'Vessel','tag_original':name,'inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2020-01'}]},None) for name in ('V1','V2')]
            book=Workbook();sheet=book.active
            sheet.append(['Tag','Inspection type','Actual inspection date','UT Progress','Report Issued'])
            sheet.append(['V1','OSI','2026-09','Done','Yes'])
            sheet.append(['V2','OSI','2026-09','In progress','Yes'])
            path=root/'ut.xlsx';book.save(path)
            rows=reconcile_workbook(store,path)['rows']
            self.assertEqual([row['completion_status'] for row in rows],['done','not_done'])
            updates=[{'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'last_inspection_month':row['last_month']},'source':preview_source(row)} for asset,row in zip(assets,rows)]
            with self.assertRaisesRegex(ValueError,'marked done'):
                apply_reconciliation(store,updates)
            for asset in assets:self.assertEqual(store.get_asset(asset['id']),asset)
            result=apply_reconciliation(store,updates[:1])
            self.assertEqual(result['updated'],1)
            self.assertEqual(store.get_asset(assets[0]['id'])['inspections'][0]['last_inspection_month'],'2026-09')
            self.assertEqual(store.get_asset(assets[1]['id'])['inspections'][0]['last_inspection_month'],'2020-01')

    def test_dates_without_completion_evidence_rejected_even_for_old_clients(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'db.sqlite')
            asset=store.save_asset(None,{'name':'Vessel','family':'Vessel','inspections':[{'inspection_type':'OSI','applicable':'Yes'}]},None)
            update={'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'last_inspection_month':'2026-09'}}
            for source in (None, {}, {'completion_evidence':[{'column':'ut progress','value':'Not done'}]}):
                if source is not None:update['source']=source
                with self.assertRaisesRegex(ValueError,'marked done'):apply_reconciliation(store,[update])
                self.assertEqual(store.get_asset(asset['id']),asset)

    def test_preview_retains_service_and_both_remark_columns(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=Store(root/'db.sqlite')
            book=Workbook();sheet=book.active
            sheet.append(['Tag','Inspection type','Actual inspection date','UT Progress','Service status','Scope remarks','Remarks'])
            sheet.append(['V1','OSI','2026-09','Done','Out of service','Scope detail','Final detail'])
            path=root/'results.xlsx';book.save(path);book.close()
            row=reconcile_workbook(store,path)['rows'][0]
            self.assertEqual(row['service_status'],'Out of service')
            self.assertEqual(row['remarks'],'Scope detail')
            self.assertEqual(row['final_remarks'],'Final detail')

    def test_apply_all_proposals_preserves_separate_remarks_and_is_idempotent(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'db.sqlite')
            asset=store.save_asset(None,{'name':'Vessel','family':'Vessel','service_status_original':'In service','inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2020-01'}]},None)
            update={'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'last_inspection_month':'2026-09','next_inspection_month':'2028-09','service_status_original':'Out of service','remarks':['Scope detail','Final detail',' scope  detail ']},'source':completed_source(asset, '2026-09', '2028-09')}
            result=apply_reconciliation(store,[update]);self.assertEqual(result['updated'],1)
            current=store.get_asset(asset['id'])
            self.assertEqual(current['service_status_original'],'Out of service')
            self.assertEqual([note['note_text'] for note in current['notes']],['Scope detail','Final detail'])
            update['version']=current['version'];self.assertEqual(apply_reconciliation(store,[update])['updated'],0)
            self.assertEqual(store.get_asset(asset['id']),current)
            update['fields']['remarks']=['Valid',None]
            with self.assertRaises(ValueError):apply_reconciliation(store,[update])
            self.assertEqual(store.get_asset(asset['id']),current)

    def test_reconciliation_never_regresses_last_or_next_dates_and_rolls_back_batch(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'db.sqlite')
            assets=[store.save_asset(None,{'name':name,'family':'Vessel','inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2026-04','next_inspection_month':'2036-04'}]},None) for name in ('First','Second')]
            for key,value in [('last_inspection_month','2021-04'),('next_inspection_month','2035-04')]:
                updates=[{'asset_id':assets[0]['id'],'version':assets[0]['version'],'inspection_type':'OSI','fields':{'remark':'Disposable rollback probe'}},{'asset_id':assets[1]['id'],'version':assets[1]['version'],'inspection_type':'OSI','fields':{key:value},'source':completed_source(assets[1], value if key=='last_inspection_month' else '2026-04', value if key=='next_inspection_month' else None)}]
                with self.assertRaisesRegex(ValueError,'older than the master|earlier than the master'):apply_reconciliation(store,updates)
                for asset in assets:self.assertEqual(store.get_asset(asset['id']),asset)

    def test_whole_retained_paragraph_does_not_get_appended_again(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'db.sqlite')
            text='Existing inspection recommendation.\n\nLater inspection history remains here.'
            asset=store.save_asset(None,{'name':'Vessel','family':'Vessel','notes':[{'note_id':'original','note_type':'Remark','note_text':text}]},None)
            result=apply_reconciliation(store,[{'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI','fields':{'remark':'existing inspection recommendation'}}])
            self.assertEqual(result['updated'],0);self.assertEqual(store.get_asset(asset['id']),asset)

    def test_unique_exact_description_uses_existing_unambiguous_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=Store(root/'db.sqlite')
            asset=store.save_asset(None,{'name':'HAWK-05ST','family':'Flowline','inspections':[{'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2026-01'}]},None)
            book=Workbook();sheet=book.active;sheet.append(['Package','Item','Last inspection date','Planned date','Inspection type'])
            sheet.append(['FLs','HAWK-05ST','Never','2025-05','UT + VT']);path=root/'results.xlsx';book.save(path);book.close()
            row=reconcile_workbook(store,path)['rows'][0]
            self.assertEqual(row['candidates'],[{'id':asset['id'],'name':'HAWK-05ST','evidence':'Exact description'}])
            self.assertEqual(row['inspection_type'],'OSI');self.assertEqual(row['last_value_kind'],'empty')


    def test_scope_fallback_preserves_multiple_or_explicitly_mixed_scopes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=Store(root/'db.sqlite')
            store.save_asset(None,{'name':'Vessel One','family':'Vessel','tag_original':'V1','inspections':[{'inspection_type':'OSI','applicable':'Yes'},{'inspection_type':'Internal','applicable':'Yes'}]},None)
            store.save_asset(None,{'name':'Vessel Two','family':'Vessel','tag_original':'V2','inspections':[{'inspection_type':'OSI','applicable':'Yes'}]},None)
            book=Workbook();sheet=book.active;sheet.append(['Tag','Last inspection date','Inspection type'])
            sheet.append(['V1','2026-09','UT + VT']);sheet.append(['V2','2026-09','OSI / Internal'])
            path=root/'results.xlsx';book.save(path);book.close()
            rows=reconcile_workbook(store,path)['rows']
            self.assertTrue(all(row['inspection_type'] is None for row in rows))

    def test_explicit_internal_is_not_replaced_with_osi_and_method_is_not_evidence(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = Store(root/'db.sqlite')
            asset = store.save_asset(None, {'name': 'Water pipeline', 'family': 'Piping',
                                            'tag_original': 'WL-014', 'inspections': [{'inspection_type': 'OSI', 'applicable': 'Yes'}]}, None)
            book = Workbook(); sheet = book.active
            sheet.append(['Tag', 'Item', 'Inspection scope', 'Actual inspection date', 'Next due date', 'UT Progress'])
            for scope in ['Internal', 'OSI / Internal', 'UT + VT', 'On-stream inspection']:
                sheet.append(['WL-014', 'Water pipeline', scope, '2026-04', '2028-04', 'Done'])
            path = root/'results.xlsx'; book.save(path); book.close()
            rows = reconcile_workbook(store, path)['rows']
            self.assertEqual([r['source_inspection_type'] for r in rows], ['Internal', None, None, 'OSI'])
            self.assertEqual([r['inspection_type'] for r in rows], ['Internal', None, 'OSI', 'OSI'])
            self.assertIn('not evidence', rows[0]['scope_issue'])
            for row in rows[:3]:
                with self.assertRaisesRegex(ValueError, 'explicitly identify'):
                    apply_reconciliation(store, [{'asset_id': asset['id'], 'version': asset['version'],
                        'inspection_type': 'OSI', 'fields': {'last_inspection_month': '2026-04'}, 'source':preview_source(row)}])
            self.assertEqual(store.get_asset(asset['id']), asset)
            row = rows[-1]
            self.assertEqual(apply_reconciliation(store, [{'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI',
                'fields':{'last_inspection_month':'2026-04'}, 'source':preview_source(row)}])['updated'],1)

    def test_identifier_conflicts_keep_alternative_matches_and_require_report_evidence(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = Store(root/'db.sqlite')
            first, second = [store.save_asset(None, {'name': name, 'family': 'Vessel', 'tag_original': tag,
                          'inspections':[{'inspection_type':'OSI','applicable':'Yes'}]}, None)
                          for tag, name in [('V-100','First audited vessel'), ('V-200','Second audited vessel')]]
            book = Workbook(); sheet = book.active
            sheet.append(['Tag', 'Asset name', 'Scope', 'Actual inspection date', 'Completion Status'])
            for tag, name in [('V-999', first['name']), ('V-100', second['name']), ('V-100', first['name'])]:
                sheet.append([tag, name, 'OSI', '2026-09', 'Done'])
            path = root/'results.xlsx'; book.save(path); book.close()
            unseen, contradiction, exact = reconcile_workbook(store, path)['rows']
            self.assertEqual([r['auto_asset_id'] for r in [unseen, contradiction, exact]], [None, None, first['id']])
            self.assertEqual({c['id'] for c in contradiction['candidates']}, {first['id'], second['id']})
            self.assertIn('different master assets', contradiction['identity_issue'])
            for row in [unseen, contradiction]:
                update = {'asset_id':first['id'],'version':first['version'],'inspection_type':'OSI',
                    'fields':{'last_inspection_month':'2026-09'},'source':preview_source(row)}
                with self.assertRaisesRegex(ValueError, 'record the identity evidence'):
                    apply_reconciliation(store, [update])
                self.assertEqual(store.get_asset(first['id']), first)
            update['source']['identity_review'] = 'Report IR-420 and drawing P-103 confirm the vessel at this location; description is a legacy label'
            self.assertEqual(apply_reconciliation(store, [update])['updated'], 1)
            self.assertEqual(store.get_asset(second['id']), second)

    def test_earlier_due_requires_documented_reason_and_same_or_updated_actual(self):
        import json, sqlite3
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory)/'db.sqlite')
            asset = store.save_asset(None, {'name':'Audit vessel','family':'Vessel','inspections':[
                {'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2025-11','next_inspection_month':'2030-05'}]}, None)
            update = {'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI',
                      'fields':{'last_inspection_month':'2026-01','next_inspection_month':'2027-01'},
                      'source':completed_source(asset,'2026-01','2027-01')}
            with self.assertRaisesRegex(ValueError, 'Record the engineering reason'):
                apply_reconciliation(store,[update])
            update['source']['earlier_due_reason']='Approved report IR-2026-441 shortens the interval due to local thinning'
            actual = update['fields'].pop('last_inspection_month')
            with self.assertRaisesRegex(ValueError, 'Apply the actual inspection month'):
                apply_reconciliation(store,[update])
            update['fields']['last_inspection_month'] = actual
            update['source']['next_original'] = '2027-07'
            with self.assertRaisesRegex(ValueError,'does not match an explicit next due'):
                apply_reconciliation(store,[update])
            update['source']['next_original'] = '2027-01'
            result = apply_reconciliation(store,[update])
            self.assertTrue(Path(result['backup']).is_file())
            saved = store.get_asset(asset['id'])
            self.assertEqual(saved['inspections'][0]['last_inspection_month'],'2026-01')
            self.assertEqual(saved['inspections'][0]['next_inspection_month'],'2027-01')
            with closing(sqlite3.connect(store.db_path)) as conn, conn:
                reason = json.loads(conn.execute("SELECT reason FROM correction_events WHERE origin='reconciliation'").fetchone()[0])
            self.assertEqual(reason[0]['earlier_due_decision'], {'actual_month':'2026-01', 'previous_due':'2030-05',
                'approved_due':'2027-01', 'inspection_type':'OSI','reason':update['source']['earlier_due_reason']})
            update.update(version=saved['version'],fields={'next_inspection_month':'2026-12'})
            update['source'].update(next_original='2026-12',last_original='2025-12')
            with self.assertRaisesRegex(ValueError, 'older than the master'):
                apply_reconciliation(store,[update])
            update['source'].update(last_original='2026-01',last_date_role='historical')
            with self.assertRaisesRegex(ValueError,'explicit actual'):
                apply_reconciliation(store,[update])
            self.assertEqual(store.get_asset(asset['id']),saved)

    def test_read_native_percentage_and_only_real_vertical_merges(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); store=Store(root/'db.sqlite')
            book=Workbook(); sheet=book.active
            sheet.append(['Category','Tag','Scope','Actual inspection date','Insp Scope & Rema   rks','UT\nProgress','Remarks','Extra'])
            progress = [1, 1, 0.999, 'Done', None, '100%', 'Done']
            for index, value in enumerate(progress, 2):
                sheet.append(['Group A' if index == 2 else None, f'VES-{index}', 'OSI', '2026-06',
                              'Inspect behind insulation' if index==2 else None, value, 'Final note' if index==2 else None, 'Retain source' if index==2 else None])
            sheet['F2'].number_format='0.00%'
            sheet['F4'].number_format='0%'
            sheet['F8']='Done'
            sheet.merge_cells('A2:A6'); sheet.merge_cells('E2:E3'); sheet.merge_cells('F5:F6')
            path=root/'results.xlsx'; book.save(path); book.close()
            preview=reconcile_workbook(store,path)
            result=preview['rows']
            self.assertEqual([r['completion_status'] for r in result], ['done','unknown','not_done','unknown','unknown','done','done'])
            self.assertEqual(result[0]['completion_evidence'][0]['value'],'100%')
            self.assertEqual(result[4]['completion_evidence'][0]['shared_range'],'F5:F6')
            self.assertEqual([r['category'] for r in result], ['Group A']*5+['',''])
            self.assertEqual([r['remarks'] for r in result[:3]],['Inspect behind insulation','Inspect behind insulation',''])
            self.assertEqual(result[1]['merged_source']['remarks'],'E2:E3')
            self.assertEqual(result[0]['final_remarks'],'Final note')
            self.assertEqual(preview['columns']['remarks']['column'],'E')
            self.assertEqual(preview['unmapped_columns'],[{'column':'H','header':'extra','populated':1}])

    def test_legacy_out_of_scope_default_is_held_without_rewriting_master(self):
        import sqlite3, json
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory)/'db.sqlite')
            inspection = {'inspection_type':'OSI','applicable':'Yes','source_sheet':'Vessels & TKs','source_row':252,
                          'last_source_cell':'N252','next_source_cell':'O252','last_original':'Out of Scope','next_original':'Out of Scope'}
            asset = store.save_asset(None, {'name':'Legacy held vessel','family':'Vessel','inspections':[inspection]}, None)
            with closing(sqlite3.connect(store.db_path)) as conn, conn:
                raw = json.loads(conn.execute('SELECT details FROM assets WHERE id=?',(asset['id'],)).fetchone()[0])
                raw['inspections'][0].pop('_owner_applicability',None)
                conn.execute('UPDATE assets SET details=? WHERE id=?',(json.dumps(raw),asset['id']))
                conn.execute('INSERT INTO source_baselines VALUES (?,?)',(asset['id'],json.dumps(raw)))
                # A legacy import does not have an owner-manual scope decision.
                conn.execute("UPDATE correction_events SET origin='import' WHERE asset_id=?",(asset['id'],))
            update = {'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI',
                      'fields':{'last_inspection_month':'2026-01'},'source':completed_source(asset,'2026-01')}
            with self.assertRaisesRegex(ValueError,'Resolve any held scope'):
                apply_reconciliation(store,[update])
            with closing(sqlite3.connect(store.db_path)) as conn, conn:
                self.assertEqual(json.loads(conn.execute('SELECT details FROM assets WHERE id=?',(asset['id'],)).fetchone()[0]),raw)

    def test_different_workbook_rows_cannot_combine_actual_and_due_for_same_scope(self):
        from inspection_app.reconciliation import apply_reconciliation
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory)/'db.sqlite')
            asset = store.save_asset(None, {'name':'Audit vessel','family':'Vessel','inspections':[
                {'inspection_type':'OSI','applicable':'Yes','last_inspection_month':'2025-11','next_inspection_month':'2029-05'}]}, None)
            base = {'asset_id':asset['id'],'version':asset['version'],'inspection_type':'OSI'}
            first = {**base,'fields':{'last_inspection_month':'2026-01'},'source':completed_source(asset,'2026-01')}
            second = {**base,'fields':{'next_inspection_month':'2031-01'},'source':completed_source(asset,'2026-01','2031-01',row=3)}
            with self.assertRaisesRegex(ValueError,'More than one workbook row'):
                apply_reconciliation(store,[first,second])
            self.assertEqual(store.get_asset(asset['id']),asset)
