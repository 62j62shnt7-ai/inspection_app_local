"""Rolling retention for verified routine copies only."""
from datetime import datetime, timedelta
from pathlib import Path
import re
import stat


DAILY_DAYS = 7
WEEKLY_WINDOWS = 4
WINDOW_DAYS = 7
RETENTION = {'daily_days':DAILY_DAYS, 'weekly_windows':WEEKLY_WINDOWS, 'weekly_window_days':WINDOW_DAYS,
             'weekly_alignment':'monday'}
_OWNER = r'[a-f0-9]{32}'
_STAMP = r'\d{8}-\d{6}'
_ROUTINE = {
    'local': re.compile(rf'inspection-auto-(?P<owner>{_OWNER})-(?P<stamp>{_STAMP})-[a-f0-9]{{8}}\.db(?:\.gz)?\Z'),
    'independent': re.compile(rf'inspection-recovery-auto-(?P<owner>{_OWNER})-(?P<stamp>{_STAMP})-[a-f0-9]{{8}}\.zip\Z'),
}


def valid_owner(owner):
    return isinstance(owner,str) and re.fullmatch(_OWNER,owner) is not None


def routine_filename(kind,owner,stamp,nonce):
    if not valid_owner(owner): raise ValueError('Invalid automatic backup owner')
    prefix,suffix=('inspection-auto-','.db.gz') if kind=='local' else ('inspection-recovery-auto-','.zip')
    return f'{prefix}{owner}-{stamp:%Y%m%d-%H%M%S}-{nonce}{suffix}'


def routine_date(kind,name,owner=None):
    match=_ROUTINE[kind].fullmatch(name)
    if not match or (owner is not None and match['owner']!=owner):
        return None
    try: return datetime.strptime(match['stamp'],'%Y%m%d-%H%M%S')
    except ValueError: return None


def _fingerprint(path):
    """Do not follow links or claim a user file that replaced a backup."""
    info=path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1:
        return None
    return [info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns]


def record_routine_copy(kind,owner,source,catalog):
    if source.parent.is_symlink() or not routine_date(kind,source.name,owner):
        raise ValueError('Routine backup was not written in a managed location')
    path=source.parent.resolve(strict=True)/source.name
    mark=_fingerprint(path)
    if mark is None:raise ValueError('Routine backup is not a regular managed file')
    catalog[str(path)]=mark
    return path


def _week_start(day):
    return day-timedelta(days=day.weekday())


def prune_routine_copies(kind,owner,replacement,catalog):
    """Only unlink recorded, unchanged copies after a verified new publication."""
    if replacement.parent.is_symlink() or replacement.parent.resolve()!=replacement.parent:
        raise ValueError('Routine backup folder changed')
    replacement_time=routine_date(kind,replacement.name,owner)
    mark=catalog.get(str(replacement))
    if not replacement_time or mark is None or _fingerprint(replacement)!=mark:
        raise ValueError('Verified routine backup changed before retention')
    # Anchor the older copies to calendar weeks. A sliding age bucket would
    # discard each day's prior weekly copy before it could reach the next week.
    first_week=_week_start(replacement_time.date()-timedelta(days=DAILY_DAYS))
    candidates=[]
    failures=0
    for key,mark in list(catalog.items()):
        path=Path(key)
        if path.parent!=replacement.parent:continue
        stamp=routine_date(kind,path.name,owner)
        if not stamp:continue
        try:
            if _fingerprint(path)!=mark:
                catalog.pop(key,None)
                continue
        except FileNotFoundError:
            catalog.pop(key,None)
            continue
        except OSError:
            failures+=1
            continue
        candidates.append((stamp,path==replacement,mark[3],path))
    kept=set()
    for stamp,is_replacement,_,path in sorted(candidates,reverse=True):
        # A clock adjustment can put a prior verified copy in the future;
        # leave it in place rather than silently discarding it.
        if stamp>replacement_time:continue
        age=(replacement_time.date()-stamp.date()).days
        if age<DAILY_DAYS:
            bucket=('daily',age)
        else:
            week=(first_week-_week_start(stamp.date())).days//WINDOW_DAYS
            bucket=('weekly',week) if week<WEEKLY_WINDOWS else None
        if is_replacement or (bucket is not None and bucket not in kept):
            kept.add(bucket)
            continue
        key=str(path)
        try:
            # Recheck immediately before deletion; never delete a replacement
            # file, even if the name is identical to one the app once made.
            if _fingerprint(path)==catalog[key]:
                path.unlink()
            catalog.pop(key,None)
        except FileNotFoundError:
            catalog.pop(key,None)
        except OSError:
            failures+=1
    return failures
