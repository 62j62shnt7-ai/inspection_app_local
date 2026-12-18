from contextlib import ExitStack, closing
from datetime import date, datetime, timedelta
from pathlib import Path
import json
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from inspection_app.backup_retention import routine_date, routine_filename
from inspection_app.backups import create_backup, list_backups, materialized_database, restore_backup, validate_database
from inspection_app.cleanup import inventory
from inspection_app.recovery import automatic_backup, backup_status, configure_backup_folder, validate_restore_package
from inspection_app.store import Store


class BackupRetentionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.store=Store(self.root/'master.db')
        self.local=self.root/'backups'
        self.external=self.root/'external';self.external.mkdir()
        configure_backup_folder(self.store,str(self.external))
        self.start=datetime(2025,1,1,12)
        self.at=self.start
        owner=self
        class FrozenDate(date):
            @classmethod
            def today(cls):return owner.at.date()
        class FrozenDateTime(datetime):
            @classmethod
            def now(cls,tz=None):return owner.at if tz is None else owner.at.astimezone(tz)
        time=ExitStack()
        for module in ('backups','recovery'):
            time.enter_context(patch(f'inspection_app.{module}.datetime',FrozenDateTime))
        time.enter_context(patch('inspection_app.recovery.date',FrozenDate))
        self.addCleanup(time.close)

    def settings(self):
        with closing(sqlite3.connect(self.store.db_path)) as conn:
            return json.loads(conn.execute('SELECT contents FROM backup_settings WHERE id=1').fetchone()[0])

    def test_limits_each_location_to_daily_and_weekly_buckets(self):
        protected=automatic_backup(self.store,force=True)
        manual=create_backup(self.store)
        # Advance far enough to leave all four weekly windows populated.
        for day in range(1,40):
            self.at=self.start+timedelta(days=day)
            latest=automatic_backup(self.store)
        expected={self.at.date()-timedelta(days=n) for n in (0,1,2,3,4,5,6,7,14,21,28)}
        for kind,folder in (('local',self.local),('independent',self.external)):
            kept=[routine_date(kind,path.name) for path in folder.iterdir() if routine_date(kind,path.name)]
            self.assertEqual(len(kept),11)
            self.assertEqual({day.date() for day in kept},expected)
        self.assertTrue(Path(protected['local_path']).is_file())
        self.assertTrue(Path(protected['independent_path']).is_file())
        self.assertTrue(manual.is_file())
        self.assertEqual(sum(row['routine'] for row in list_backups(self.store)),11)
        self.assertEqual(sum(row['routine'] for row in inventory(self.store)['items']['recovery_packages']),11)
        with materialized_database(latest['local_path']) as database:
            validate_database(self.store,database)
        validate_restore_package(latest['independent_path'])
        self.assertEqual(backup_status(self.store)['retention']['daily_days'],7)
        self.assertNotIn('routine_copies',backup_status(self.store))

    def test_failed_replacements_leave_prior_copy_for_that_location(self):
        previous=automatic_backup(self.store)
        old_local=Path(previous['local_path']);old_external=Path(previous['independent_path'])
        self.at+=timedelta(days=40)
        with patch('inspection_app.recovery.create_backup',side_effect=OSError('disk full')):
            with self.assertRaises(OSError):automatic_backup(self.store)
        self.assertTrue(old_local.is_file())
        self.assertTrue(old_external.is_file())
        with patch('inspection_app.recovery.export_master_package',side_effect=OSError('drive offline')):
            self.assertFalse(automatic_backup(self.store)['independent_success'])
        self.assertFalse(old_local.exists())  # local independent of external failure
        self.assertTrue(old_external.is_file())
        self.assertTrue(automatic_backup(self.store,force=True)['independent_success'])
        self.assertTrue(old_external.is_file())  # safety/manual never triggers pruning
        self.at+=timedelta(days=1)
        automatic_backup(self.store)
        self.assertFalse(old_external.exists())

    def test_untracked_replacement_and_other_installation_files_are_untouched(self):
        prior=automatic_backup(self.store)
        old_local=Path(prior['local_path']);old_local.write_bytes(b'user replacement file')
        owner=self.settings()['routine_owner']
        matching=self.external/routine_filename('independent',owner,self.at,'deadbeef')
        matching.write_bytes(b'not written by this app')
        foreign=self.external/routine_filename('independent','f'*32,self.at,'abcd4321')
        foreign.write_bytes(b'another installation')
        legacy=self.external/f'inspection-recovery-{self.at:%Y%m%d-%H%M%S}-12345678.zip'
        legacy.write_bytes(b'legacy unclassified')
        self.at+=timedelta(days=40)
        automatic_backup(self.store)
        self.assertEqual(old_local.read_bytes(),b'user replacement file')
        self.assertEqual(matching.read_bytes(),b'not written by this app')
        self.assertEqual(foreign.read_bytes(),b'another installation')
        self.assertEqual(legacy.read_bytes(),b'legacy unclassified')

    def test_locked_older_copy_warns_without_invalidating_new_backup(self):
        old=Path(automatic_backup(self.store)['independent_path'])
        self.at+=timedelta(days=40)
        original=Path.unlink
        def lock(path,*args,**kwargs):
            if path==old:raise PermissionError('file open')
            return original(path,*args,**kwargs)
        with patch.object(Path,'unlink',lock):
            new=automatic_backup(self.store)
        self.assertTrue(new['independent_success'])
        self.assertIn('1 older independent',new['retention_warning'])
        self.assertTrue(old.is_file())
        validate_restore_package(new['independent_path'])
        self.at+=timedelta(days=1)
        status=automatic_backup(self.store)
        self.assertNotIn('retention_warning',status)
        self.assertFalse(old.exists())

    def test_restoring_another_database_preserves_only_this_installations_ledger(self):
        original=automatic_backup(self.store)
        owner=self.settings()['routine_owner']
        foreign_dir=self.root/'foreign';foreign_dir.mkdir()
        foreign=Store(foreign_dir/'master.db')
        foreign_routine=Path(automatic_backup(foreign)['local_path'])
        foreign_backup=create_backup(foreign,compress=True)
        restore_backup(self.store,foreign_backup)
        settings=self.settings()
        self.assertEqual(settings['routine_owner'],owner)
        # The ledger uses absolute, resolved paths. macOS temp paths can start with /var.
        self.assertNotIn(str(foreign_routine.resolve()),settings['routine_copies']['local'])
        self.assertIn(str(Path(original['local_path']).resolve()),settings['routine_copies']['local'])
        self.at+=timedelta(days=40)
        automatic_backup(self.store)
        self.assertFalse(Path(original['local_path']).exists())
        self.assertTrue(foreign_routine.is_file())
