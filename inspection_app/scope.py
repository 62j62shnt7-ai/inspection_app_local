"""Owner applicability decisions and their three-way comparison with workbook scope."""


def source_out_of_scope(value):
    return ' '.join(str(value or '').casefold().split()) == 'out of scope'


OWNER_SCOPE_KEY = '_owner_applicability'


def owner_scope(current, previous_source=None):
    """Recover older unverified edits from a known source baseline; never infer from rental status."""
    value = current.get('applicable')
    if value not in ('Yes', 'No'):
        return False
    return (current.get(OWNER_SCOPE_KEY) == value or not previous_source or
            previous_source is not None and previous_source.get('applicable') in ('Yes', 'No', 'Review')
            and previous_source['applicable'] != value)


def record_manual_scope(previous, inspections):
    prior = {row['inspection_type']: row for row in previous}
    for row in inspections:
        old = prior.get(row.get('inspection_type'), {})
        value = row.get('applicable')
        row.pop(OWNER_SCOPE_KEY, None)
        if value in ('Yes', 'No') and (value != old.get('applicable') or old.get(OWNER_SCOPE_KEY) == value):
            row[OWNER_SCOPE_KEY] = value


def scope_protection(current, previous_source, incoming):
    if not owner_scope(current, previous_source) or current.get('applicable') == incoming:
        return None
    changed = not previous_source or previous_source.get('applicable') != incoming
    return {
        'disposition': 'keep_owner_scope',
        'explanation': ('Keep the master scope decision. The workbook scope changed or has no comparable baseline; review the difference.'
                        if changed else 'Keep the master scope decision. The workbook scope is unchanged.'),
        'review': changed,
    }


def effective_scope(conn, asset, previous_source=None):
    """Overlay pre-v3 importer defaults for display/planning; do not change saved rows.

    Both the current row and its persisted workbook baseline must tie the literal
    wording to the same inspection/source cells. A verified or documented owner
    decision takes precedence. Other free text (including 'OOS' or 'rental')
    does not establish inspection scope.
    """
    from . import payloads
    candidates = [r for r in asset.get('inspections', [])
                  if r.get('applicable') == 'Yes' and r.get(OWNER_SCOPE_KEY) != 'Yes'
                  and r.get('source_sheet') and r.get('source_row')
                  and any(source_out_of_scope(r.get(k)) for k in ('last_original','next_original','last_inspection_status','scheduling_condition'))]
    if not candidates: return asset
    if previous_source is None:
        record = conn.execute('SELECT contents FROM source_baselines WHERE asset_id=?', (asset['id'],)).fetchone()
        previous_source = payloads.loads(record[0]) if record else {}
    baseline = {r.get('inspection_type'):r for r in previous_source.get('inspections', [])}
    from .quality import current_verifications
    verified = current_verifications(conn, asset)
    journal = None
    for row in candidates:
        kind = row['inspection_type']
        source = baseline.get(kind, {})
        if not (source.get('applicable') == 'Yes' and
                all(source.get(k) and source[k] == row.get(k) for k in ('source_sheet','source_row','last_source_cell','next_source_cell')) and
                any(source_out_of_scope(source.get(k)) for k in ('last_original','next_original','last_inspection_status','scheduling_condition'))):
            continue
        if f'inspections.{kind}.applicable' in verified:
            continue
        if journal is None:
            journal = {}
            for before_raw,after_raw in conn.execute(
                    "SELECT before_json,after_json FROM correction_events WHERE asset_id=? AND origin IN ('manual','bulk','bulk-revert') ORDER BY revision",
                    (asset['id'],)):
                before = payloads.loads(before_raw) or {}; after = payloads.loads(after_raw) or {}
                prior = {i.get('inspection_type'):i.get('applicable') for i in before.get('inspections', [])}
                for item in after.get('inspections', []):
                    key, value = item.get('inspection_type'), item.get('applicable')
                    if value != prior.get(key): journal[key] = value
        if journal.get(kind) == 'Yes':
            row[OWNER_SCOPE_KEY] = 'Yes'
        else:
            row['applicable'] = 'Review'
    return asset
