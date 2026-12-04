"""Portable checksummed recovery packages and independent backup status."""
from . import payloads
from contextlib import closing
from datetime import datetime, date, timezone, timedelta
from pathlib import Path
import hashlib
import json
import os
import re
import secrets
import sqlite3
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED, BadZipFile
from .store import serialized
from .backups import create_backup, restore_backup, compact_database_copy
from .backup_retention import RETENTION, prune_routine_copies, record_routine_copy, routine_filename, valid_owner


_DIGEST = re.compile(r'[a-f0-9]{64}\Z')
_INDEPENDENT_RETRY_DELAY = timedelta(minutes=5)
_FOLDER_SETUP_NOTICE = 'Backup folder selected. Run Back up and test copy to verify it.'


def source_evidence(conn, include_staged=True):
    """Return required/deleted digests for the committed (and active staged) imports."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='import_batches'").fetchone():
        return set(), set()
    states = ('committed', 'staged') if include_staged else ('committed',)
    required, deleted = set(), set()
    for digest, raw in conn.execute("SELECT digest,contents FROM import_batches WHERE state IN ("+','.join('?'*len(states))+")", states):
        if not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
            raise ValueError('Invalid source archive digest in import history')
        batch = payloads.loads(raw)
        (deleted if batch.get('evidence_deleted') or batch.get('source_archive_deleted') else required).add(digest)
    return required, deleted-required


def _file_digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def source_archive_status(store,include_staged=False):
    """Check restored originals, not merely the existence of a named file."""
    folder = Path(store.db_path).parent/'source-archives'
    unavailable = set()
    with closing(sqlite3.connect(store.db_path)) as conn:
        required, deleted = source_evidence(conn, include_staged=include_staged)
    if folder.is_symlink() or not folder.is_dir():
        return required, deleted
    for digest in required:
        path = folder/(digest+'.xlsx')
        try:
            if path.is_symlink() or not path.is_file() or _file_digest(path)!=digest:
                unavailable.add(digest)
        except OSError:
            unavailable.add(digest)
    return unavailable, deleted


def _settings(conn):
    conn.execute('CREATE TABLE IF NOT EXISTS backup_settings (id INTEGER PRIMARY KEY CHECK(id=1), contents TEXT NOT NULL)')
    row=conn.execute('SELECT contents FROM backup_settings WHERE id=1').fetchone()
    return json.loads(row[0]) if row else {}


def _save_settings(conn,settings):
    conn.execute('INSERT OR REPLACE INTO backup_settings VALUES (1,?)',(json.dumps(settings),))


def _status_view(settings):
    status={key:value for key,value in settings.items() if key not in ('routine_owner','routine_copies','routine_warnings')}
    # Older releases wrote an informational setup prompt into the error field.
    # It never meant a copy failed or that the tested folder could not be written.
    if status.get('folder') and status.get('error') == _FOLDER_SETUP_NOTICE:
        status['error'] = None
    if status.get('folder') and not status.get('independent_success') and not status.get('error'):
        status['independent_pending'] = True
    status['retention']=RETENTION.copy()
    warnings=settings.get('routine_warnings',{})
    if warnings:status['retention_warning']=' '.join(warnings.values())
    return status


def _record_for_retention(settings,kind,path,replacements):
    catalog=settings.setdefault('routine_copies',{}).setdefault(kind,{})
    warnings=settings.setdefault('routine_warnings',{})
    try:
        replacement=record_routine_copy(kind,settings['routine_owner'],path,catalog)
        replacements.append((kind,replacement,catalog))
    except (OSError,ValueError):
        warnings[kind]=f'The {kind} backup was saved, but older routine copies could not be reviewed safely.'


@serialized
def invalidate_deleted_local_backup(store,deleted_paths):
    deleted={str(Path(path).resolve()) for path in deleted_paths}
    if not deleted:return False
    with closing(sqlite3.connect(store.db_path)) as conn,conn:
        settings=_settings(conn)
        recorded=settings.get('local_path')
        if not recorded or str(Path(recorded).resolve()) not in deleted:return False
        for key in ('day','local_path','local_at'):settings.pop(key,None)
        settings['local_success']=False
        _save_settings(conn,settings)
        return True


@serialized
def backup_status(store):
    with closing(sqlite3.connect(store.db_path)) as conn,conn:
        return _status_view(_settings(conn))


@serialized
def configure_backup_folder(store,folder):
    if not isinstance(folder,str) or not folder.strip(): raise ValueError('Enter an existing folder path')
    destination=Path(folder).expanduser().resolve()
    if not destination.is_dir(): raise ValueError('Choose an existing writable folder')
    if destination==Path(store.db_path).resolve().parent or destination==Path(store.db_path).resolve().parent/'backups':
        raise ValueError('Choose a separate folder for the independent copy')
    # Complete authorized deletions while their original folder is still trusted.
    from .cleanup import recover_pending_cleanup
    try:
        recover_pending_cleanup(store)
    except OSError as exc:
        raise ValueError('Pending cleanup could not finish; release the file and retry.') from exc
    # Prove access without overwriting user files.
    with tempfile.TemporaryFile(dir=destination): pass
    with closing(sqlite3.connect(store.db_path)) as conn,conn:
        settings=_settings(conn)
        if settings.get('folder')!=str(destination) or not settings.get('independent_success'):
            for key in ('independent_day','independent_at','independent_path','independent_retry_at','independent_folder_unavailable'):
                settings.pop(key,None)
            settings.update(independent_success=False,error=None)
        if settings.get('folder')!=str(destination):
            settings.get('routine_warnings',{}).pop('independent',None)
        settings['folder']=str(destination);_save_settings(conn,settings)
    return backup_status(store)


@serialized
def export_master_package(store,destination,allow_missing_sources=False):
    destination=Path(destination)
    with tempfile.TemporaryDirectory() as tmp:
        database=Path(tmp)/'master.db'
        compact_database_copy(store.db_path, database)
        files={'master.db':database}
        unavailable=set()
        relocations={}
        with closing(sqlite3.connect(database)) as conn:
            required,_=source_evidence(conn)
        archives=Path(store.db_path).parent/'source-archives'
        if archives.is_symlink():
            raise ValueError('Source archive folder cannot be a symbolic link')
        for digest in sorted(required):
            path=archives/(digest+'.xlsx')
            if path.is_symlink(): raise ValueError('Source archive cannot be a symbolic link')
            if not path.is_file():
                if not allow_missing_sources:raise ValueError('Required source archive is missing: '+digest)
                unavailable.add(digest)
                continue
            actual=_file_digest(path)
            if actual!=digest:
                if not allow_missing_sources:
                    raise ValueError('Source archive checksum mismatch: '+path.name)
                # Safety packages retain damaged bytes at a referenced source
                # path without representing them as the original workbook.
                unavailable.add(digest);relocations[digest]=actual
            files['source-archives/'+actual+'.xlsx']=path
        manifest={'format':'inspection-master-recovery','version':1,'created_at':datetime.now(timezone.utc).isoformat(),
                  'files':{name:_file_digest(path) for name,path in files.items()}}
        # Misnamed archives may supply another expected digest (including a
        # pair of swapped files). Availability describes the final package.
        unavailable.difference_update(name.split('/')[-1][:-5] for name in files if name.startswith('source-archives/'))
        if unavailable:manifest['unavailable_sources']=sorted(unavailable)
        if relocations:manifest['source_relocations']=relocations
        fd,temporary=tempfile.mkstemp(dir=destination.parent,suffix='.partial');os.close(fd)
        try:
            with ZipFile(temporary,'w',ZIP_DEFLATED) as package:
                package.writestr('manifest.json',json.dumps(manifest,ensure_ascii=False))
                for name,path in files.items():package.write(path,name)
            validate_restore_package(temporary)
            with open(temporary,'r+b') as stream:
                os.fsync(stream.fileno())
            os.replace(temporary,destination)
        finally:Path(temporary).unlink(missing_ok=True)
    return destination


def validate_restore_package(path):
    try:
        with ZipFile(path) as package:
            names=package.namelist()
            if len(names)!=len(set(names)): raise ValueError('Duplicate recovery package entries')
            if sum(info.file_size for info in package.infolist())>1024*1024*1024: raise ValueError('Recovery package is too large')
            manifest=json.loads(package.read('manifest.json'))
            if not isinstance(manifest,dict) or manifest.get('format')!='inspection-master-recovery' or manifest.get('version')!=1 or not isinstance(manifest.get('files'),dict) or 'master.db' not in manifest['files']:
                raise ValueError('Unsupported recovery package')
            unavailable=manifest.get('unavailable_sources',[])
            if not isinstance(unavailable,list) or any(not isinstance(digest,str) or not re.fullmatch(r'[a-f0-9]{64}',digest) for digest in unavailable) or len(set(unavailable))!=len(unavailable):
                raise ValueError('Invalid unavailable-source inventory')
            if any('source-archives/'+digest+'.xlsx' in manifest['files'] for digest in unavailable):
                raise ValueError('Unavailable source is also present in recovery inventory')
            relocations=manifest.get('source_relocations',{})
            if not isinstance(relocations,dict) or any(not re.fullmatch(r'[a-f0-9]{64}',old) or not isinstance(new,str) or not re.fullmatch(r'[a-f0-9]{64}',new) or old==new or 'source-archives/'+new+'.xlsx' not in manifest['files'] for old,new in relocations.items()):
                raise ValueError('Invalid source relocation inventory')
            if set(names)!=set(manifest['files'])|{'manifest.json'}: raise ValueError('Recovery package inventory mismatch')
            for name,digest in manifest['files'].items():
                if name!='master.db' and not (name.startswith('source-archives/') and len(name.split('/'))==2 and name.split('/')[1]==digest+'.xlsx'):
                    raise ValueError('Unsafe recovery package entry')
                if hashlib.sha256(package.read(name)).hexdigest()!=digest: raise ValueError('Recovery package checksum mismatch')
            with tempfile.TemporaryDirectory() as tmp:
                database=Path(tmp)/'master.db';database.write_bytes(package.read('master.db'))
                with closing(sqlite3.connect(database)) as conn:
                    payloads.validate_payloads(conn)
                    required,_=source_evidence(conn)
                    for digest in required-set(unavailable):
                        if 'source-archives/'+digest+'.xlsx' not in manifest['files']:
                            raise ValueError('Required source archive is missing from recovery package')
            return manifest
    except (BadZipFile,KeyError,TypeError,json.JSONDecodeError) as exc:
        raise ValueError('Invalid recovery package') from exc


@serialized
def restore_master_package(store,path):
    manifest=validate_restore_package(path)
    # Validate the database before installing any archives or replacing live data.
    # A committed cleanup must finish against its original DB before installing
    # incoming archives. Legacy ZIPs may contain unreferenced files; keep those
    # intact in the supplied ZIP without adding them to the live archive folder.
    from .cleanup import recover_pending_cleanup
    recover_pending_cleanup(store)
    with tempfile.TemporaryDirectory() as tmp,ZipFile(path) as package:
        database=Path(tmp)/'master.db';database.write_bytes(package.read('master.db'))
        from .backups import validate_database
        validate_database(store,database)
        with closing(sqlite3.connect(database)) as conn:
            required,_=source_evidence(conn)
        folder=Path(store.db_path).parent/'source-archives'
        if folder.is_symlink(): raise ValueError('Source archive folder cannot be a symbolic link')
        folder.mkdir(exist_ok=True)
        # Preserve the pre-restore database and even damaged source bytes before
        # replacing any archive. Publish to a unique path, never over a copy.
        copies=Path(store.db_path).parent/'recovery-copies'
        if copies.is_symlink(): raise ValueError('Recovery folder cannot be a symbolic link')
        copies.mkdir(exist_ok=True)
        for _ in range(100):
            safety=copies/('inspection-recovery-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+secrets.token_hex(4)+'.zip')
            try:
                fd=os.open(safety,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
                os.close(fd)
                break
            except FileExistsError:
                continue
        else:
            raise ValueError('Could not allocate a unique recovery protection name')
        try:
            export_master_package(store,safety,allow_missing_sources=True)
        except BaseException:
            safety.unlink(missing_ok=True)
            raise
        installed=[]
        replaced=[]
        try:
            for digest in sorted(required):
                name='source-archives/'+digest+'.xlsx'
                if name not in manifest['files']:continue
                target=folder/Path(name).name
                if target.is_symlink(): raise ValueError('Source archive cannot be a symbolic link')
                if target.is_file() and _file_digest(target)==manifest['files'][name]:
                    continue
                fd,temporary=tempfile.mkstemp(dir=folder,suffix='.partial')
                try:
                    with os.fdopen(fd,'wb') as stream:stream.write(package.read(name));stream.flush();os.fsync(stream.fileno())
                    if target.exists():
                        fd,old_name=tempfile.mkstemp(dir=folder,prefix='.restore-',suffix='.partial')
                        old=Path(old_name)
                        with os.fdopen(fd,'wb') as stream:
                            stream.write(target.read_bytes());stream.flush();os.fsync(stream.fileno())
                        replaced.append((target,old))
                    else:
                        installed.append(target)
                    os.replace(temporary,target)
                finally:Path(temporary).unlink(missing_ok=True)
            result=restore_backup(store,database)
        except Exception:
            for target in installed:target.unlink(missing_ok=True)
            for target,old in replaced:os.replace(old,target)
            raise
        else:
            for _,old in replaced:old.unlink(missing_ok=True)
    if manifest.get('unavailable_sources') and not result.get('warning'):
        result['warning']='This package records '+str(len(manifest['unavailable_sources']))+' source archives as unavailable when it was created.'
    return {**result,'archives_restored':len(installed)+len(replaced),'safety_package':str(safety)}


@serialized
def automatic_backup(store,force=False):
    with closing(sqlite3.connect(store.db_path)) as conn,conn:
        settings=_settings(conn)
        if not force and not valid_owner(settings.get('routine_owner')):
            settings['routine_owner']=secrets.token_hex(16)
            settings.pop('routine_copies',None)
            settings.pop('routine_warnings',None)
            _save_settings(conn,settings)
    routine_owner=None if force else settings['routine_owner']
    replacements=[]
    today=date.today().isoformat()
    now=datetime.now(timezone.utc)
    local_needed=force or not settings.get('local_success') or settings.get('day')!=today
    if local_needed:
        local=create_backup(store,compress=True,routine_owner=routine_owner)
        settings.update(day=today,local_success=True,local_path=str(local),local_at=now.isoformat())
        if routine_owner:_record_for_retention(settings,'local',local,replacements)
    folder=settings.get('folder')
    if folder:
        # Old settings only stored "day"; infer their independent day without
        # confusing it with a local copy made after an independent failure.
        independent_day=settings.get('independent_day')
        if not independent_day and settings.get('independent_success'):
            if settings.get('independent_at'):
                try: independent_day=datetime.fromisoformat(settings['independent_at']).astimezone().date().isoformat()
                except (TypeError, ValueError): pass
            if independent_day:
                settings['independent_day']=independent_day
        if force or independent_day!=today or not settings.get('independent_success'):
            destination=Path(folder)
            try:
                retry_at=datetime.fromisoformat(settings.get('independent_retry_at',''))
                cooling_down=now<retry_at
            except (TypeError, ValueError):
                cooling_down=False
            # Following a disconnect, the next ordinary edit can retry as
            # soon as the folder is reachable. Other failures back off.
            returned=bool(settings.get('independent_folder_unavailable')) and _folder_available(destination)
            if force or not cooling_down or returned:
                folder_available=_folder_available(destination)
                try:
                    if not folder_available:raise ValueError('Independent backup folder is unavailable')
                    stamp=datetime.now()
                    nonce=secrets.token_hex(4)
                    filename=(routine_filename('independent',routine_owner,stamp,nonce) if routine_owner else
                              f'inspection-recovery-{stamp:%Y%m%d-%H%M%S}-{nonce}.zip')
                    target=destination/filename
                    export_master_package(store,target)
                    settings.update(independent_success=True,independent_day=today,independent_at=datetime.now(timezone.utc).isoformat(),independent_path=str(target),error=None)
                    for key in ('independent_retry_at','independent_folder_unavailable'):
                        settings.pop(key,None)
                    if routine_owner:_record_for_retention(settings,'independent',target,replacements)
                except (OSError,ValueError,sqlite3.DatabaseError) as exc:
                    settings.update(independent_success=False,error=str(exc),independent_retry_at=(now+_INDEPENDENT_RETRY_DELAY).isoformat(),independent_folder_unavailable=not folder_available)
            elif not local_needed:
                return _status_view(settings)
        elif not local_needed:
            return _status_view(settings)
    elif local_needed or not settings.get('error'):
        settings.update(independent_success=False,error='Choose an independent backup folder in Data & backups')
    else:
        return _status_view(settings)
    with closing(sqlite3.connect(store.db_path)) as conn,conn:_save_settings(conn,settings)
    if replacements:
        warnings=settings.setdefault('routine_warnings',{})
        for kind,path,catalog in replacements:
            try:
                failed=prune_routine_copies(kind,routine_owner,path,catalog)
                if failed:
                    warnings[kind]=f'{failed} older {kind} routine backup(s) could not be removed. They were left in place.'
                else:
                    warnings.pop(kind,None)
            except (OSError,ValueError):
                warnings[kind]=f'The {kind} backup was saved, but older routine copies could not be reviewed safely.'
        with closing(sqlite3.connect(store.db_path)) as conn,conn:_save_settings(conn,settings)
    return _status_view(settings)


def _folder_available(path):
    try: return not path.is_symlink() and path.is_dir() and path.resolve()==path
    except OSError: return False
