"""Preview completed inspection batches and update existing master records."""
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from difflib import SequenceMatcher
from decimal import Decimal
import re
import json
import uuid
import unicodedata
from xml.etree.ElementTree import iterparse
from .store import serialized
from .months import validate_month
from .mutations import next_revision, record_event
from .scope import effective_scope
import sqlite3
import openpyxl
from openpyxl.utils.cell import range_boundaries, get_column_letter


def normalized(value):
    return re.sub(r'[^a-z0-9]', '', str(value or '').lower())


# Only complete, recognizable well codes qualify. A prose description with a well
# mentioned in passing is not evidence that it refers to that well's flowline.
_FLOWLINE_PREFIXES = r'SWAG|NEAG|PACIFIC|MEGHAR|HAWK|EBED|WD|AG'
_FLOWLINE_ANNOTATION = re.compile(r"""\(\s*\d+(?:\.\d+)?\s*(?:"|''|IN(?:CH)?)?\s*FLOW\s*LINE\s*\)\s*$""", re.I)


def flowline_code(value):
    text = str(value or '').strip().upper()
    text = _FLOWLINE_ANNOTATION.sub('', text).strip()
    text = re.sub(r'^FLOW\s*LINE\s+', '', text)
    service = 'WSW' if re.search(r'\s+WSW$', text) else ''
    if service:
        text = re.sub(r'\s+WSW$', '', text).strip()
    match = re.fullmatch(rf'({_FLOWLINE_PREFIXES})[ #_-]*((?:[A-Z]?[ #_-]*)?\d[A-Z0-9 #_-]*)', text)
    if not match:
        return None
    suffix = match.group(2)
    tokens = re.findall(r'[A-Z]+|\d+', suffix)
    if len(suffix) > 35 or any(part.isalpha() and (len(part) > 3 or part in ('TO', 'AND', 'FM')) for part in tokens):
        return None
    return (match.group(1), tuple((part.lstrip('0') or '0') if part.isdigit() else part for part in tokens), service)


def trunk_code(value):
    text = str(value or '')
    return tuple(next(iter(re.findall(pattern, text, flags=re.I)), '').upper()
                 for pattern in (r'\btrunk\s*line\s*[-:]?\s*([a-z])\b',
                                 r'\bheader\s*[-:]?\s*([a-z])\b'))


def description_hints(value):
    text = str(value or '')
    sizes = re.findall(r"""(?<![\w./])([1-9]\d?(?:\.\d+)?)\s*(?:"|''|[- ]\s*inch\b)""", text, flags=re.I)
    # A reducer or multi-size item does not have one unambiguous diameter.
    size = str(float(sizes[0])) if len(sizes) == 1 and not re.search(r'\d\s*[x×]\s*\d', text, re.I) else ''
    return (*trunk_code(text), size)


def fuzzy_evidence(known, score):
    label = f'Similar description ({round(score * 100)}%)'
    if not known:
        return label
    names = ('trunk line letter', 'header letter', 'line size')
    return label + ' · ' + ', '.join(f'{names[index]} {"agrees" if agrees else "differs"}'
                                    for index, agrees in known)


from .months import parse_month as month

def inspection_type(value):
    text = str(value or '').lower()
    if re.search(r'\b(?:not applicable|not required|out of scope|not performed|no inspection|no internal|no external|no osi)\b', text):
        return None
    internal = bool(re.search(r'\binternal\b', text))
    osi = bool(re.search(r'\bosi\b|\bexternal\b|\bon[\s-]*stream\b', text))
    return None if internal == osi else ('Internal' if internal else 'OSI')


_SCOPE_WORDS = re.compile(r'\binternal\b|\bosi\b|\bexternal\b|\bon[\s-]*stream\b', re.I)
_COMPLETION_COLUMNS = {'status', 'ut status', 'inspection status', 'completion status',
                       'ut completion status', 'progress', 'ut progress', 'done',
                       'completed', 'ut completed', 'inspection completed'}


def completion_status(evidence):
    """Require explicit, consistent completion evidence, never report issuance."""
    states = []
    for entry in evidence:
        label = str(entry.get('column') or '').strip().lower()
        if label not in _COMPLETION_COLUMNS:
            continue
        text = str(entry.get('value') or '').strip().lower()
        if not text:
            continue
        dedicated = label in ('done', 'completed', 'ut completed', 'inspection completed')
        if text in ('done', 'completed', 'complete', 'finished', '100%', '100') or (dedicated and text in ('yes', 'true')):
            states.append('unknown' if entry.get('shared_range') else 'done')
        elif text in ('not done', 'not completed', 'incomplete', 'pending', 'not started', 'in progress', 'ongoing', 'no', 'false', '0', '0%'):
            states.append('not_done')
        elif re.fullmatch(r'\d+(?:\.\d+)?\s*%', text) and 0 <= float(text.replace('%', '')) <= 100:
            states.append(('unknown' if entry.get('shared_range') else 'done') if float(text.replace('%', '')) == 100 else 'not_done')
        else:
            states.append('unknown')
    if 'not_done' in states:
        return 'not_done'
    return 'done' if states and all(state == 'done' for state in states) else 'unknown'


def displayed_progress(cell):
    value = cell.value
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 1:
        fmt = re.sub(r'"[^"]*"|\\.|\[[^\]]*\]', '', cell.number_format).split(';', 1)[0]
        if re.search(r'[0#?]%$', fmt.strip()):
            # Require a true 100%. Do not round 0.999 to completion.
            return format((Decimal(str(value)) * 100).normalize(), 'f') + '%'
    return str(value) if value is not None else ''


def merged_ranges(book, sheet):
    """Read actual Excel merge declarations without loading unrelated sheets."""
    namespace = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    with book._archive.open(sheet._worksheet_path) as xml:
        data = None
        for event, element in iterparse(xml, events=('start', 'end')):
            if event == 'start' and element.tag == namespace + 'sheetData':
                data = element
            if event != 'end':
                continue
            if element.tag == namespace + 'mergeCell':
                ref = element.attrib['ref']
                first_col, first_row, last_col, last_row = range_boundaries(ref)
                if first_col == last_col and first_row != last_row:
                    yield first_col - 1, first_row, last_row, ref
            elif element.tag == namespace + 'row' and data is not None:
                data.remove(element)
            element.clear()


def identifier_kind(label):
    if 'package' in label:
        return 'mixed' if 'asset' in label else 'package'
    if label == 'asset id':
        return 'id'
    return 'tag' if 'tag' in label else 'asset_number'


_ID_FIELDS = {'id':'id', 'asset_number':'asset_number_original', 'tag':'tag_original', 'package':'pack_original'}


def identifier_key(value):
    key = normalized(value)
    return '' if key in ('na', 'none', 'unknown', 'null', 'notapplicable', 'tbd', 'notavailable') else key


def identity_key_matches(asset, identifier, column_kind):
    key = identifier_key(identifier)
    return bool(key and any(normalized(asset.get(field)) == key for kind, field in _ID_FIELDS.items()
                            if kind != 'package' and column_kind in (kind, 'mixed')))


def identity_assessment(candidate, identifier, column_kind, description, exact_names, exact_ids):
    """A candidate from a shared package or description is a review suggestion, not a confirmed identity."""
    if not candidate:
        return None
    exact_name = normalized(description) != '' and normalized(description) == normalized(candidate.get('name'))
    others = [a['id'] for a in exact_names if a['id'] != candidate['id']]
    if others and not exact_name:
        return 'The incoming description exactly matches another master asset. Check both records against the inspection report.'
    if exact_ids and any(item['id'] != candidate['id'] for item in exact_ids) and not any(item['id'] == candidate['id'] for item in exact_ids):
        return 'The incoming identifier points to a different master asset. Verify the report tag and physical location.'
    if identifier_key(identifier) and column_kind not in ('mixed', 'package') and not identity_key_matches(candidate, identifier, column_kind):
        return 'The incoming identifier does not agree with this master asset. An exact description is not enough; verify the tag and location.'
    left, right = description_hints(description), description_hints(candidate.get('name'))
    if any(a and b and a != b for a, b in zip(left, right)):
        return 'The description disagrees with the master on line size, trunk line or header. Verify which line was inspected.'
    if not identity_key_matches(candidate, identifier, column_kind):
        return 'The workbook does not identify this asset uniquely by asset ID, asset number or tag. Confirm the asset against the inspection record.'
    if len(exact_ids) != 1:
        return 'The incoming identifier is shared. Verify which master asset was inspected.'
    return None


def remark_present(text, notes):
    """Match complete retained paragraphs, never arbitrary text substrings."""
    def normalize(value):
        value = ' '.join(unicodedata.normalize('NFC', value).split()).casefold()
        return re.sub(r'(?<!\.)\.$', '', value)
    target = normalize(text)
    blocks = [normalize(block) for note in notes for block in re.split(r'\n\s*\n', note) if block.strip()]
    for start in range(len(blocks)):
        combined = ''
        for block in blocks[start:]:
            combined += (' ' if combined else '') + block
            if combined == target:
                return True
            if not target.startswith(combined + ' '):
                break
    return False


def reconcile_workbook(store, path):
    # Own the file handle: read-only worksheet iterators may outlive book.close().
    with open(path, 'rb') as source:
        book = openpyxl.load_workbook(source, data_only=True, read_only=True)
        try:
            sheet = book['Full Inspection Plan'] if 'Full Inspection Plan' in book else book.active
            rows = sheet.iter_rows()
            header = None
            for index, cells in enumerate(rows, 1):
                if index > 15: break
                labels = [' '.join(str(c.value or '').casefold().split()) for c in cells]
                def column(predicate):
                    return next((i for i, label in enumerate(labels) if predicate(label)), None)
                identifier = column(lambda x: x in ('asset id', 'asset number', 'asset#', 'tag', 'tag number', 'package', 'package number') or ('package' in x and 'asset' in x))
                scope = column(lambda x: x in ('inspection type', 'scope', 'inspection scope') or 'inspection category' in x)
                last = column(lambda x: ('date' in x or 'month' in x) and ('last' in x or 'actual' in x or 'completion' in x or 'completed' in x or x in ('ut date', 'inspection date')))
                actual = column(lambda x: ('date' in x or 'month' in x) and not any(word in x for word in ('planned', 'next', 'due', 'last', 'previous')) and (x in ('ut date', 'inspection date') or any(word in x for word in ('actual', 'completion', 'completed'))))
                if actual is not None:
                    last = actual
                planned = column(lambda x: 'planned' in x and ('date' in x or 'month' in x))
                next_due = column(lambda x: ('next' in x or 'due' in x) and ('date' in x or 'month' in x) and 'planned' not in x)
                if identifier is not None and scope is not None and any(v is not None for v in (last, planned, next_due)):
                    completion_columns = [i for i, label in enumerate(labels) if label in _COMPLETION_COLUMNS]
                    header = {'identifier':identifier, 'description':column(lambda x:x in ('item', 'description', 'asset name', 'name')), 'category':column(lambda x:x == 'category'), 'last':last, 'next':next_due, 'service':column(lambda x:x in ('service status','original service status')), 'progress':column(lambda x:'ut progress' in x or x == 'progress'), 'report':column(lambda x:'report issued' in x), 'final_remarks':column(lambda x:x.replace(' ', '') in ('remarks', 'finalremarks')), 'planned':planned, 'scope':scope, 'remarks':column(lambda x:'scope' in x and 'remark' in x.replace(' ', ''))}
                    break
            if not header:
                raise ValueError('Workbook needs an asset ID, number, tag or package; an inspection type (OSI or Internal); and an actual/last inspection date, next due date or planned date.')
            id_kind = identifier_kind(labels[header['identifier']])
            shared_columns = {p for p in (header['identifier'], header['category'], header['scope'], header['remarks'], header['final_remarks'], header['progress'], header['report'], header['service'], *completion_columns) if p is not None}
            merged_starts = defaultdict(list)
            for col, first, last_row, ref in merged_ranges(book, sheet):
                if col in shared_columns and first > index:
                    merged_starts[first].append((col, last_row, ref))
            present_columns = set(header.values()) | set(completion_columns)
            unmapped = {i: {'column': get_column_letter(i + 1), 'header': name, 'populated': 0}
                        for i, name in enumerate(labels) if name and i not in present_columns}
            with closing(sqlite3.connect(store.db_path)) as conn:
                assets = [effective_scope(conn, {**json.loads(details), 'id': asset_id, 'name': name, 'family': family})
                          for asset_id, name, family, details in
                          conn.execute('SELECT id,name,family,details FROM assets ORDER BY id')]
            assets = [a for a in assets if a.get('record_status') != 'Archived']
            by_id = {a['id']: a for a in assets}
            exact_by_key, exact_by_name, named = defaultdict(list), defaultdict(list), []
            for asset in assets:
                seen = set()
                for field, label in [('id', 'Exact asset ID'), ('asset_number_original', 'Exact asset number'),
                                     ('tag_original', 'Exact tag'), ('pack_original', 'Exact package')]:
                    key = normalized(asset.get(field))
                    if key and key not in seen:
                        exact_by_key[key].append({'id': asset['id'], 'name': asset['name'], 'evidence': label})
                        seen.add(key)
                name = normalized(asset.get('name'))
                if len(name) >= 3:
                    exact_by_name[name].append(asset)
                if len(name) >= 8:
                    named.append((name, asset))
            flowline_index, name_hints = defaultdict(list), {}
            for asset in assets:
                if asset.get('source_sheet') == 'FLs' or normalized(asset.get('family')) == 'flowline':
                    code = flowline_code(asset.get('name'))
                    if code:
                        prefix, suffix, service = code
                        flowline_index[code].append(asset)
                        if service:
                            flowline_index[(prefix, suffix, '')].append(asset)
                name_hints[asset['id']] = description_hints(asset.get('name'))
            suggestions = {}
            result = []
            shared = {}
            for row_number, cells in enumerate(rows, index + 1):
                shared = {col: span for col, span in shared.items() if span[1] >= row_number}
                for col, last_row, ref in merged_starts.get(row_number, ()):
                    if col < len(cells):
                        shared[col] = (cells[col], last_row, ref)
                def source_cell(pos):
                    if pos is None or pos >= len(cells):
                        return None
                    return shared[pos][0] if pos in shared else cells[pos]
                def value(key):
                    cell = source_cell(header[key])
                    return cell.value if cell is not None else None
                ident, desc = str(value('identifier') or '').strip(), str(value('description') or '').strip()
                if not desc and not (ident and cells[header['identifier']].value is not None): continue
                for pos, entry in unmapped.items():
                    if pos < len(cells) and cells[pos].value is not None:
                        entry['populated'] += 1
                key = identifier_key(ident)
                exact_ids = exact_by_key.get(key, [])
                exact_names = exact_by_name.get(normalized(desc), [])
                candidates = exact_ids
                if not candidates:
                    code = flowline_code(desc)
                    # A well code is only a suggestion, even if there is one record.
                    code_assets = flowline_index.get(code)
                    if code_assets and (len(normalized(desc)) < 8 or not exact_names):
                        candidates = [{'id': a['id'], 'name': a['name'],
                                       'evidence': 'Review well-code match · verify line size and service'}
                                      for a in code_assets]
                if not candidates:
                    needle = normalized(desc)
                    hints = description_hints(desc)
                    cache_key = (needle, hints)
                    if cache_key not in suggestions:
                        if exact_names and len(needle) >= 8:
                            suggestions[cache_key] = [{'id': a['id'], 'name': a['name'], 'evidence': 'Exact description'}
                                                   for a in exact_names]
                        else:
                            scored = []
                            if len(needle) >= 8:
                                for name, asset in named:
                                    matcher = SequenceMatcher(None, needle, name)
                                    # Both quick ratios are upper bounds on the full ratio.
                                    if matcher.real_quick_ratio() < .68 or matcher.quick_ratio() < .68:
                                        continue
                                    score = matcher.ratio()
                                    if score >= .68:
                                        known = [(i, left == right) for i, (left, right) in
                                                 enumerate(zip(hints, name_hints[asset['id']])) if left and right]
                                        agrees = sum(same for _, same in known)
                                        conflicts = len(known) - agrees
                                        scored.append((score, agrees, conflicts, asset, known))
                            suggestions[cache_key] = [{'id': a['id'], 'name': a['name'],
                                                       'evidence': fuzzy_evidence(known, score)}
                                                      for score, _, _, a, known in
                                                      sorted(scored, key=lambda item: (-item[2], item[1], item[0]), reverse=True)[:5]]
                    candidates = suggestions[cache_key]
                # Keep contradictory exact alternatives in the review queue instead of
                # treating the identifier or the description as automatically overriding the other.
                candidates = list(candidates)
                if exact_ids:
                    candidates += [{'id': a['id'], 'name': a['name'], 'evidence': 'Exact description · disagrees with identifier'}
                                   for a in exact_names if a['id'] not in {c['id'] for c in candidates}]
                matched = by_id[candidates[0]['id']] if len(candidates) == 1 else None
                identity_issue = identity_assessment(matched, ident, id_kind, desc, exact_names, exact_ids)
                if exact_ids and exact_names and not ({a['id'] for a in exact_names} & {c['id'] for c in exact_ids}):
                    identity_issue = 'The incoming identifier and description point to different master assets. Verify the inspection report before choosing.'
                auto_asset_id = matched['id'] if matched and not identity_issue and candidates[0]['evidence'].startswith('Exact') else None
                explicit_kind = inspection_type(value('scope'))
                kind = explicit_kind
                kind_source = 'Workbook scope' if kind else None
                if kind is None and not _SCOPE_WORDS.search(str(value('scope') or '')) and matched and candidates[0]['evidence'].startswith('Exact'):
                    kinds = {i.get('inspection_type') for i in matched.get('inspections', []) if str(i.get('applicable')).lower() == 'yes' and i.get('inspection_type') in ('OSI', 'Internal')}
                    if len(kinds) == 1:
                        kind = kinds.pop()
                        kind_source = 'Suggested from master applicability; not workbook evidence for date updates'
                scope_issue = ('Workbook scope is mixed, excluded or unclear' if not explicit_kind and _SCOPE_WORDS.search(str(value('scope') or ''))
                               else 'Workbook does not explicitly identify an inspection type' if not explicit_kind else None)
                if explicit_kind and header['scope'] in shared:
                    scope_issue = 'The inspection scope is shared by multiple rows. Confirm it for each row in the workbook before updating dates'
                if kind == 'Internal' and matched and not re.search(r'tank|vessel', matched.get('family', ''), re.I):
                    scope_issue = 'Workbook explicitly says Internal, but the master asset is not a vessel or tank. This is not evidence of on-stream completion.'
                last_raw = str(value('last') or '').strip()
                empty_history = actual is None and last_raw.casefold() in ('', 'none', 'never', 'na', 'n/a', 'not applicable', 'check history')
                last_kind = 'dated' if month(value('last')) else ('empty' if empty_history or not last_raw else 'invalid')
                completion_evidence = []
                for i in completion_columns:
                    cell = source_cell(i)
                    if cell is None:
                        continue
                    entry = {'column': labels[i], 'value': displayed_progress(cell), 'source_cell': getattr(cell, 'coordinate', f'{get_column_letter(i + 1)}{row_number}')}
                    if i in shared:
                        entry['shared_range'] = shared[i][2]
                    completion_evidence.append(entry)
                merged_source = {field: shared[col][2] for field, col in header.items() if col in shared}
                result.append({'completion_status':completion_status(completion_evidence), 'completion_evidence':completion_evidence, 'source_sheet':sheet.title,'row':row_number,'identifier':ident,'identifier_kind':id_kind,'description':desc,'category':str(value('category') or ''),'scope':str(value('scope') or ''),'source_inspection_type':explicit_kind,'inspection_type':kind,'inspection_type_source':kind_source,'scope_issue':scope_issue,'identity_issue':identity_issue,'auto_asset_id':auto_asset_id,'merged_source':merged_source,'last_date_role':'actual' if actual is not None else 'historical','last_value_kind':last_kind,'last_month':month(value('last')), 'last_original':str(value('last') or ''), 'next_month':month(value('next')), 'next_original':str(value('next') or ''), 'service_status':str(value('service') or ''), 'progress':displayed_progress(source_cell(header['progress'])) if source_cell(header['progress']) is not None else '', 'report':str(value('report') or ''), 'final_remarks':str(value('final_remarks') or ''), 'planned_month':month(value('planned')),'planned_original':str(value('planned') or ''),'remarks':str(value('remarks') or ''),'candidates':candidates,'ambiguous':len(candidates)>1})
            if not result: raise ValueError('No plan items found in the workbook.')
            columns = {field: {'column': get_column_letter(pos + 1), 'header': labels[pos]}
                       for field, pos in header.items() if pos is not None}
            for pos in completion_columns:
                if pos != header['progress']:
                    columns[f'Completion evidence {get_column_letter(pos + 1)}'] = {'column': get_column_letter(pos + 1), 'header': labels[pos]}
            return {'sheet':sheet.title,'rows':result,'purpose':'completed-inspections','columns':columns,
                    'unmapped_columns':[entry for entry in unmapped.values() if entry['populated']]}
        finally:
            book.close()


def source_month(value):
    # openpyxl formats genuine Excel datetimes as an ISO datetime for display.
    text = str(value or '').strip()
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?', text):
        try:
            return month(datetime.fromisoformat(text))
        except ValueError:
            return None
    return month(text)


def review_reference(value):
    return ' '.join(value.split()) if isinstance(value, str) and 0 < len(value) <= 2000 and value.strip() else None


def validate_date_source(source, kind, fields):
    scope = source.get('scope')
    if inspection_type(scope) != kind or source.get('scope_shared_range'):
        raise ValueError('The workbook must explicitly identify the selected inspection scope on this row. Correct the source and preview again.')
    if not isinstance(source.get('sheet'), str) or not source['sheet'].strip() or type(source.get('row')) is not int or source['row'] < 1:
        raise ValueError('Source sheet and row are required. Preview the workbook again.')
    actual = source_month(source.get('last_original')) if source.get('last_date_role') == 'actual' else None
    if not actual:
        raise ValueError('An explicit actual inspection date is required. Historical last inspection and planned dates are reference only.')
    if 'last_inspection_month' in fields and fields['last_inspection_month'] != actual:
        raise ValueError('Selected last inspection month does not match the source actual date. Correct the workbook and preview again.')
    if 'next_inspection_month' in fields:
        next_due = source_month(source.get('next_original'))
        if fields['next_inspection_month'] != next_due:
            raise ValueError('Selected next due month does not match an explicit next due date in this row. Planned dates are reference only.')
        if next_due < actual:
            raise ValueError('Next due cannot be before the actual inspection month.')
    return actual


def recon_asset_lookup(assets):
    exact_ids, exact_names = defaultdict(list), defaultdict(list)
    for asset in assets:
        for key in {normalized(asset.get(field)) for field in _ID_FIELDS.values()} - {''}:
            exact_ids[key].append(asset)
        exact_names[normalized(asset.get('name'))].append(asset)
    return exact_ids, exact_names


@serialized
def apply_reconciliation(store, updates):
    """Apply explicitly reviewed changes together, preserving an earlier backup."""
    if not isinstance(updates, list) or not updates or len(updates) > 2000:
        raise ValueError('Select at least one change')
    allowed = {'last_inspection_month', 'next_inspection_month', 'service_status_original', 'remark', 'remarks'}
    grouped, date_evidence = {}, {}
    for item in updates:
        if not isinstance(item, dict) or not isinstance(item.get('asset_id'), str) or not isinstance(item.get('version'), int):
            raise ValueError('Invalid reconciliation update')
        if 'source' in item and (not isinstance(item['source'], dict) or len(json.dumps(item['source'])) > 50000):
            raise ValueError('Invalid reconciliation source evidence')
        fields = item.get('fields')
        if not isinstance(fields, dict) or not fields or not set(fields) <= allowed or item.get('inspection_type') not in ('OSI', 'Internal'):
            raise ValueError('Invalid reconciliation fields or inspection type')
        for key, value in fields.items():
            if key == 'remarks':
                if not isinstance(value, list) or not value or len(value) > 100 or any(not isinstance(text, str) or not text.strip() or len(text) > 10000 for text in value):
                    raise ValueError('Invalid proposed remarks')
                continue
            if not isinstance(value, str) or not value.strip() or len(value) > 10000:
                raise ValueError('Selected values must not be blank')
            if key.endswith('_month'): validate_month(value)
        if any(key.endswith('_month') for key in fields):
            source = item.get('source', {})
            evidence = source.get('completion_evidence')
            if not isinstance(evidence, list) or not all(isinstance(entry, dict) for entry in evidence) or completion_status(evidence) != 'done':
                raise ValueError('Incoming inspection must be explicitly marked done before its dates can update the master. Preview the workbook again.')
            date_evidence[id(item)] = validate_date_source(source, item['inspection_type'], fields)
        grouped.setdefault(item['asset_id'], []).append(item)
    from .recovery import automatic_backup
    backup = automatic_backup(store, force=True)['local_path']
    versions = {}
    with closing(sqlite3.connect(store.db_path)) as conn, conn:
        conn.execute('BEGIN IMMEDIATE')
        if date_evidence:
            active_assets = []
            effective_inspections = {}
            for asset_id, name, family, raw in conn.execute('SELECT id,name,family,details FROM assets'):
                details = json.loads(raw)
                if details.get('record_status') != 'Archived':
                    asset = {**details, 'id': asset_id, 'name': name, 'family': family}
                    active_assets.append(asset)
                    if asset_id in grouped:
                        effective_inspections[asset_id] = {i['inspection_type']: i.get('applicable') for i in effective_scope(conn, asset).get('inspections', [])}
            exact_ids, exact_names = recon_asset_lookup(active_assets)
        for asset_id, items in grouped.items():
            row = conn.execute('SELECT name,family,version,details FROM assets WHERE id=?', (asset_id,)).fetchone()
            if not row or any(item['version'] != row[2] for item in items):
                raise ValueError('Master record changed since review. Reload and review again.')
            name, family, version, raw = row
            details = json.loads(raw)
            if details.get('record_status') == 'Archived': raise ValueError('Archived assets cannot be updated')
            used, used_date_scopes, evidence_log = set(), set(), []
            for item in items:
                kind, fields = item['inspection_type'], item['fields']
                source = dict(item.get('source', {}))
                if kind == 'Internal' and not re.search(r'tank|vessel', family, re.I):
                    raise ValueError('Internal inspections are limited to tanks and vessels')
                for key in fields:
                    identity = (kind if key.endswith('_month') else 'asset', key)
                    if identity in used: raise ValueError('Conflicting changes for the same field')
                    used.add(identity)
                if id(item) in date_evidence:
                    if kind in used_date_scopes:
                        raise ValueError('More than one workbook row proposes dates for this inspection. Review the competing rows before applying.')
                    used_date_scopes.add(kind)
                    inspection = next((i for i in details.get('inspections', []) if i.get('inspection_type') == kind), None)
                    if not inspection or effective_inspections.get(asset_id, {}).get(kind) != 'Yes':
                        raise ValueError('An applicable master inspection is required before updating its dates. Resolve any held scope in the master first.')
                    ident, col_type, desc = source.get('identifier'), source.get('identifier_kind'), source.get('description')
                    identity_issue = identity_assessment({**details, 'id': asset_id, 'name': name}, ident, col_type, desc,
                                                         exact_names.get(normalized(desc), []) if len(normalized(desc)) >= 3 else [],
                                                         exact_ids.get(identifier_key(ident), []))
                    identity_review = review_reference(source.get('identity_review'))
                    if identity_issue and not identity_review:
                        raise ValueError('Confirm the asset against the inspection report and record the identity evidence before updating dates. ' + identity_issue)
                    if identity_review:
                        source['identity_decision'] = {'asset_id': asset_id, 'reference': identity_review, 'issue': identity_issue}
                    actual = date_evidence[id(item)]
                    current_actual = inspection.get('last_inspection_month')
                    if current_actual and actual < current_actual:
                        raise ValueError('Incoming inspection date is older than the master. Do not replace newer inspection history or its due date.')
                    for key in ('last_inspection_month', 'next_inspection_month'):
                        if key in fields:
                            current = inspection.get(key)
                            if current and fields[key] < current:
                                reason = review_reference(source.get('earlier_due_reason'))
                                if key != 'next_inspection_month' or not reason:
                                    raise ValueError('Incoming next due is earlier than the master. Record the engineering reason in individual review before applying.')
                                if actual != current_actual and fields.get('last_inspection_month') != actual:
                                    raise ValueError('Apply the actual inspection month with the earlier due date, or save the actual month and review again.')
                                source['earlier_due_decision'] = {'inspection_type': kind, 'actual_month': actual,
                                                                  'previous_due': current, 'approved_due': fields[key],
                                                                  'reason': reason}
                            inspection[key] = fields[key]
                if source:
                    evidence_log.append(source)
                if 'service_status_original' in fields: details['service_status_original'] = fields['service_status_original']
                remarks = fields.get('remarks', []) + ([fields['remark']] if 'remark' in fields else [])
                existing_notes = [note.get('note_text', '') for note in details.get('notes', [])]
                for text in remarks:
                    if remark_present(text, existing_notes):
                        continue
                    details.setdefault('notes', []).append({'note_id':str(uuid.uuid4()),'asset_id':asset_id,'note_type':'Remark','note_text':text})
                    existing_notes.append(text)
            if details == json.loads(raw):
                continue
            store._validate_details(family, details)
            revision = next_revision(conn)
            versions[asset_id] = revision
            record_event(conn, asset_id, {'name': name, 'family': family, **json.loads(raw)}, {'name': name, 'family': family, **details}, 'reconciliation', revision, reason=json.dumps(evidence_log, ensure_ascii=False))
            conn.execute('UPDATE assets SET details=?, version=? WHERE id=?', (json.dumps(details,ensure_ascii=False), revision, asset_id))
    if hasattr(store, '_previews'): store._previews.clear()
    return {'updated':len(versions), 'versions':versions, 'backup':str(backup)}
