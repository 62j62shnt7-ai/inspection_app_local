from pathlib import Path
import tempfile
import unittest
from inspection_app.store import Store


class RecoveryTests(unittest.TestCase):
    def test_recovery_zip_is_scoped_to_the_active_master_and_supports_legacy_extras(self):
        import json
        from zipfile import ZipFile
        from inspection_app.recovery import export_master_package, restore_master_package
        from inspection_app.imports import preview_import, apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            def imported(name):
                folder=root/name;folder.mkdir()
                store=Store(folder/'master.db')
                store.save_asset(None,{'name':name,'family':'Flowline'},None)
                workbook=export_workbook(store,folder/'source.xlsx')
                preview=preview_import(store,workbook);apply_import(store,preview['token'])
                return store, 'source-archives/'+preview['digest']+'.xlsx', workbook.read_bytes()
            source,source_entry,_=imported('Source master')
            target,target_entry,original=imported('Previous target master')
            package=export_master_package(source,root/'recovery.zip')
            result=restore_master_package(target,package)
            with ZipFile(result['safety_package']) as protection:
                self.assertEqual(protection.read(target_entry),original)
                self.assertNotIn(source_entry,protection.namelist())
            updated=export_master_package(target,root/'updated.zip')
            with ZipFile(updated) as exported:
                self.assertIn(source_entry,exported.namelist())
                self.assertNotIn(target_entry,exported.namelist())
                # Older versions put unrelated archives in otherwise valid ZIPs.
                manifest=json.loads(exported.read('manifest.json'))
                manifest['files'][target_entry]=Path(target_entry).stem
                legacy=root/'legacy.zip'
                with ZipFile(legacy,'w') as old:
                    old.writestr('manifest.json',json.dumps(manifest))
                    for entry in exported.namelist():
                        if entry!='manifest.json':old.writestr(entry,exported.read(entry))
                    old.writestr(target_entry,original)
            fresh=root/'fresh';fresh.mkdir()
            self.assertEqual(restore_master_package(Store(fresh/'master.db'),legacy)['archives_restored'],1)
            self.assertTrue((fresh/source_entry).is_file())
            self.assertFalse((fresh/target_entry).exists())

    def test_database_only_restore_reports_unavailable_or_damaged_sources(self):
        from inspection_app.backups import create_backup, restore_backup
        from inspection_app.imports import preview_import, apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=Store(root/'master.db')
            source.save_asset(None,{'name':'Asset','family':'Flowline'},None)
            workbook=export_workbook(source,root/'source.xlsx')
            preview=preview_import(source,workbook);apply_import(source,preview['token'])
            backup=create_backup(source,compress=True)
            fresh=root/'fresh';fresh.mkdir()
            target=Store(fresh/'master.db')
            self.assertIn('1 original source workbook',restore_backup(target,backup)['warning'])
            archives=fresh/'source-archives';archives.mkdir(exist_ok=True)
            archive=archives/(preview['digest']+'.xlsx');archive.write_bytes(b'damaged original')
            self.assertIn('damaged',restore_backup(target,backup)['warning'])
            archive.write_bytes(workbook.read_bytes())
            self.assertIsNone(restore_backup(target,backup)['warning'])

    def test_package_restores_database_and_source_archives_to_clean_directory(self):
        from inspection_app.recovery import export_master_package, restore_master_package
        from inspection_app.imports import preview_import,apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); (root/'source').mkdir();(root/'target').mkdir()
            source=Store(root/'source'/'master.db')
            a=source.save_asset(None,{'name':'Synthetic','family':'Flowline'},None)
            workbook=export_workbook(source,root/'source.xlsx')
            apply_import(source,preview_import(source,workbook)['token'])
            package=export_master_package(source,root/'recovery.zip')
            target=Store(root/'target'/'master.db')
            restore_master_package(target,package)
            self.assertEqual(target.get_asset(a['id'])['name'],'Synthetic')
            self.assertEqual(len(list((root/'target'/'source-archives').glob('*.xlsx'))),1)

    def test_recovery_repairs_corrupt_existing_archive(self):
        from inspection_app.recovery import export_master_package, restore_master_package
        from inspection_app.imports import preview_import, apply_import
        from inspection_app.exports import export_workbook
        from zipfile import ZipFile
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); store = Store(root/'master.db')
            asset = store.save_asset(None, {'name':'Synthetic','family':'Flowline'}, None)
            workbook = export_workbook(store, root/'source.xlsx')
            batch = preview_import(store, workbook); apply_import(store, batch['token'])
            package = export_master_package(store, root/'good.zip')
            archive = root/'source-archives'/(batch['digest']+'.xlsx')
            original = archive.read_bytes(); damaged = b'damaged original bytes'
            archive.write_bytes(damaged)
            result = restore_master_package(store, package)
            self.assertEqual(archive.read_bytes(), original)
            self.assertEqual(store.get_asset(asset['id'])['name'], 'Synthetic')
            with ZipFile(result['safety_package']) as protection:
                self.assertIn(damaged, [protection.read(n) for n in protection.namelist() if n.startswith('source-archives/')])

    def test_failed_restore_rolls_back_replaced_archive(self):
        from unittest.mock import patch
        from inspection_app.recovery import export_master_package, restore_master_package
        from inspection_app.imports import preview_import, apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); store = Store(root/'master.db')
            asset = store.save_asset(None, {'name':'Before','family':'Flowline'}, None)
            workbook = export_workbook(store, root/'source.xlsx')
            batch = preview_import(store, workbook); apply_import(store, batch['token'])
            package = export_master_package(store, root/'good.zip')
            archive = root/'source-archives'/(batch['digest']+'.xlsx')
            damaged = b'damaged bytes'; archive.write_bytes(damaged)
            prior_database = Path(store.db_path).read_bytes()
            with patch('inspection_app.recovery.restore_backup', side_effect=OSError('injected')):
                with self.assertRaises(OSError):
                    restore_master_package(store, package)
            self.assertEqual(archive.read_bytes(), damaged)
            self.assertEqual(Path(store.db_path).read_bytes(), prior_database)
            self.assertEqual(store.get_asset(asset['id'])['name'], 'Before')
            restore_master_package(store, package)
            self.assertEqual(archive.read_bytes(), workbook.read_bytes())

    def test_failed_safety_publication_leaves_existing_protection_and_archives(self):
        from unittest.mock import patch
        from inspection_app.recovery import export_master_package, restore_master_package
        from inspection_app.imports import preview_import, apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); store = Store(root/'master.db')
            asset = store.save_asset(None, {'name':'Before','family':'Flowline'}, None)
            workbook = export_workbook(store, root/'source.xlsx')
            batch = preview_import(store, workbook); apply_import(store, batch['token'])
            package = export_master_package(store, root/'good.zip')
            copies = root/'recovery-copies'; copies.mkdir(exist_ok=True)
            existing = copies/'inspection-recovery-20261102-123456-deadbeef.zip'
            existing.write_bytes(b'previous protection')
            archive = root/'source-archives'/(batch['digest']+'.xlsx')
            archive.write_bytes(b'damaged')
            with patch('inspection_app.recovery.export_master_package', side_effect=OSError('disk full')):
                with self.assertRaises(OSError): restore_master_package(store, package)
            self.assertEqual(existing.read_bytes(), b'previous protection')
            self.assertEqual(archive.read_bytes(), b'damaged')
            self.assertEqual(store.get_asset(asset['id'])['name'], 'Before')

    def test_disk_full_during_package_write_preserves_destination_and_database(self):
        import errno
        from unittest.mock import patch
        from inspection_app.recovery import export_master_package
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); store = Store(root / 'master.db')
            asset = store.save_asset(None, {'name': 'Synthetic', 'family': 'Flowline'}, None)
            destination = root / 'existing.zip'
            destination.write_bytes(b'previous package')
            with patch('inspection_app.recovery.ZipFile.write', side_effect=OSError(errno.ENOSPC, 'No space')):
                with self.assertRaises(OSError):
                    export_master_package(store, destination)
            self.assertEqual(destination.read_bytes(), b'previous package')
            self.assertEqual(store.get_asset(asset['id'])['name'], 'Synthetic')
            self.assertEqual(list(root.glob('*.partial')), [])

    def test_safety_package_name_collision_preserves_existing_copy(self):
        from unittest.mock import patch
        from datetime import datetime
        from inspection_app.recovery import export_master_package, restore_master_package
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); store = Store(root/'master.db')
            package = export_master_package(store, root/'good.zip')
            folder = root/'recovery-copies'; folder.mkdir()
            name = 'inspection-recovery-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'-deadbeef.zip'
            existing = folder/name; existing.write_bytes(b'prior protection')
            with patch('inspection_app.recovery.secrets.token_hex', side_effect=['deadbeef','abcdef12','12345678']):
                result = restore_master_package(store, package)
            self.assertEqual(existing.read_bytes(), b'prior protection')
            self.assertNotEqual(Path(result['safety_package']), existing)

    def test_writable_folder_is_pending_without_a_false_error_then_copies_automatically(self):
        from inspection_app.recovery import backup_status, configure_backup_folder, validate_restore_package
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); folder=root/'external';folder.mkdir()
            store=Store(root/'master.db')
            pending=configure_backup_folder(store,str(folder))
            self.assertTrue(pending['independent_pending'])
            self.assertIsNone(pending['error'])
            self.assertFalse(pending['independent_success'])
            self.assertEqual(list(folder.iterdir()), [])
            store.save_asset(None,{'name':'First edit','family':'Flowline'},None)
            saved=backup_status(store)
            self.assertTrue(saved['independent_success'])
            self.assertFalse(saved.get('independent_pending'))
            self.assertIsNone(saved['error'])
            validate_restore_package(saved['independent_path'])

    def test_legacy_setup_notice_is_not_exposed_as_a_failed_backup(self):
        from inspection_app.recovery import _status_view, _FOLDER_SETUP_NOTICE
        inputs={'folder':'local copy folder','error':_FOLDER_SETUP_NOTICE,'independent_success':False}
        status=_status_view(inputs)
        self.assertTrue(status['independent_pending'])
        self.assertIsNone(status['error'])
        self.assertEqual(inputs['error'],_FOLDER_SETUP_NOTICE)
        failed=_status_view({**inputs,'error':'Independent backup folder is unavailable'})
        self.assertFalse(failed.get('independent_pending'))
        self.assertEqual(failed['error'],'Independent backup folder is unavailable')

    def test_unavailable_independent_folder_reports_partial_failure(self):
        from inspection_app.recovery import configure_backup_folder, backup_status, automatic_backup
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); folder=root/'external';folder.mkdir()
            store=Store(root/'master.db')
            configure_backup_folder(store,str(folder))
            folder.rmdir()
            automatic_backup(store,force=True)
            status=backup_status(store)
            self.assertTrue(status['local_success'])
            self.assertFalse(status['independent_success'])
            self.assertTrue(status['error'])

    def test_reconnected_folder_is_retried_same_day_without_rewriting_local_backup(self):
        from inspection_app.recovery import automatic_backup, backup_status, configure_backup_folder
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);folder=root/'external';folder.mkdir()
            store=Store(root/'master.db');configure_backup_folder(store,str(folder))
            folder.rmdir()
            first=automatic_backup(store)
            self.assertTrue(first['local_success'])
            self.assertFalse(first['independent_success'])
            self.assertEqual(automatic_backup(store)['independent_retry_at'],first['independent_retry_at'])
            folder.mkdir()
            store.save_asset(None,{'name':'Next edit','family':'Flowline'},None)
            final=backup_status(store)
            self.assertTrue(final['independent_success'])
            self.assertEqual(final['local_path'],first['local_path'])
            self.assertTrue(Path(final['independent_path']).is_file())

    def test_unwritable_independent_backup_has_backoff_and_force_override(self):
        from unittest.mock import patch
        from inspection_app.recovery import automatic_backup, configure_backup_folder
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);folder=root/'external';folder.mkdir()
            store=Store(root/'master.db');configure_backup_folder(store,str(folder))
            with patch('inspection_app.recovery.export_master_package',side_effect=PermissionError('drive read only')) as save:
                first=automatic_backup(store)
                self.assertEqual(first['error'],'drive read only')
                self.assertEqual(automatic_backup(store),first)
                self.assertEqual(save.call_count,1)
            self.assertTrue(automatic_backup(store,force=True)['independent_success'])

    def test_excel_recovery_invalidates_same_day_copy_status_until_next_edit(self):
        from inspection_app.excel_io import export_full_workbook, preview_recovery, apply_recovery
        from inspection_app.recovery import automatic_backup, backup_status, configure_backup_folder
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);copies=root/'external';copies.mkdir()
            store=Store(root/'master.db')
            configure_backup_folder(store,str(copies))
            store.save_asset(None,{'name':'Asset','family':'Flowline'},None)
            workbook=export_full_workbook(store,root/'recovery.xlsx')
            old=automatic_backup(store,force=True)
            apply_recovery(store,preview_recovery(store,workbook)['token'],True)
            pending=backup_status(store)
            self.assertFalse(pending['independent_success'])
            self.assertNotIn('independent_at',pending)
            self.assertNotIn('day',pending)
            store.save_asset(None,{'name':'First edit after recovery','family':'Flowline'},None)
            new=backup_status(store)
            self.assertTrue(new['independent_success'])
            self.assertNotEqual(new['independent_path'],old['independent_path'])

    def test_missing_committed_source_archive_prevents_false_complete_package(self):
        from inspection_app.recovery import export_master_package
        from inspection_app.imports import preview_import,apply_import
        from inspection_app.exports import export_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root/'master.db')
            store.save_asset(None,{'name':'Synthetic','family':'Flowline'},None)
            path=export_workbook(store,root/'source.xlsx')
            apply_import(store,preview_import(store,path)['token'])
            for archive in (root/'source-archives').glob('*.xlsx'):archive.unlink()
            with self.assertRaisesRegex(ValueError,'archive|source'):
                export_master_package(store,root/'incomplete.zip')

    def test_restore_resets_machine_local_backup_success(self):
        from inspection_app.recovery import configure_backup_folder,automatic_backup,export_master_package,restore_master_package,backup_status
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'source').mkdir();(root/'target').mkdir();(root/'copy').mkdir()
            source=Store(root/'source'/'master.db');configure_backup_folder(source,str(root/'copy'))
            source.save_asset(None,{'name':'A','family':'Flowline'},None)
            self.assertTrue(backup_status(source)['independent_success'])
            path=export_master_package(source,root/'package.zip')
            target=Store(root/'target'/'master.db');restore_master_package(target,path)
            status=backup_status(target)
            self.assertFalse(status.get('independent_success',False))
            self.assertIsNone(status.get('day'))
            self.assertIsNone(status.get('folder'))
            target.save_asset(None,{'name':'B','family':'Flowline'},None)
            self.assertIn(str(root/'target'),backup_status(target)['local_path'])

    def test_changing_copy_folder_retries_on_next_edit_even_same_day(self):
        from inspection_app.recovery import automatic_backup,configure_backup_folder,backup_status
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);store=Store(root/'master.db')
            automatic_backup(store,force=True)
            folder=root/'copies';folder.mkdir();configure_backup_folder(store,str(folder))
            store.save_asset(None,{'name':'A','family':'Flowline'},None)
            self.assertTrue(backup_status(store)['independent_success'])
            self.assertTrue(list(folder.glob('*.zip')))

    def test_deleting_current_local_backup_invalidates_status_and_retries_before_next_edit(self):
        from inspection_app.backups import create_backup,delete_saved_backups,list_backups
        from inspection_app.recovery import automatic_backup,backup_status
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp)/'master.db')
            older=create_backup(store);current=automatic_backup(store,force=True)
            self.assertTrue(Path(current['local_path']).is_file())
            delete_saved_backups(store,[older.name])
            self.assertEqual(backup_status(store)['local_path'],current['local_path'])
            deleted=delete_saved_backups(store,[Path(current['local_path']).name])
            self.assertEqual(deleted['deleted'],[Path(current['local_path']).name])
            status=backup_status(store)
            self.assertFalse(status['local_success'])
            self.assertNotIn('local_path',status)
            self.assertNotIn('local_at',status)
            self.assertNotIn('day',status)
            self.assertEqual(list_backups(store),[])
            store.save_asset(None,{'name':'Next edit','family':'Flowline'},None)
            retried=backup_status(store)
            self.assertTrue(retried['local_success'])
            self.assertTrue(Path(retried['local_path']).is_file())
            self.assertNotEqual(retried['local_path'],current['local_path'])
