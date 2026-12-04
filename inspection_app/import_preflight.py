"""Read-only evidence for an initial import. This does not resolve owner decisions."""
from collections import Counter, defaultdict
import re
from .validation import validate_record
from .quality import identity_findings

# Advisory only. Import values, classifications and quality rules are unchanged.
_CHECK_SCHEDULE_SOURCE = frozenset({
    'check', 'confirm', 'need action', 'repeated', 'replaced', 'demolished',
    'removed', 'gre', 'hdpe', 'hot refractory', 'w/blower', 'osi-adv-overdue',
})


def coverage_reason(cells):
    values = {re.sub(r'\d+$', '', cell['source_cell']): str(cell.get('original_value') or '').strip() for cell in cells}
    text = ' '.join(values.values()).casefold()
    if re.search(r'\b(?:needs?\s+to\s+be\s+added|will\s+be\s+added)\b', text):
        return 0, 'possible_equipment', 'Source mentions adding equipment to the plan; verify asset identity and scope'
    if list(values) == ['B'] and values['B'].isdigit():
        return 2, 'sequence_only', 'Sequence number only; no equipment description supplied'
    # Suggest a reading of the row, never promote it or declare it safe to skip.
    if (re.match(r'^(?:note|remarks?|reference)\s*:', text)
            or re.search(r'\b(?:existing|listed) in (?:the )?(?:vessels|another|other) (?:tab|sheet)\b', text)
            or re.match(r'^(?:for .+ area:|best regards\b|mob(?:ile)?\s*:)', text)):
        return 1, 'note_or_reference', 'Looks like a note, heading or reference; check it against the register'
    if (re.match(r'^\d+\s+(?:(?:horizontal|vertical|gauge|diesel|gas|choke)\s+)*(?:wells?|tanks?|separators?|boots?|manifolds?)\b', text)
            or re.match(r'^[a-z][\w-]*[- ]\d+[a-z]?\s*:\s*\S', text)):
        return 0, 'possible_equipment', 'Possible equipment description or tag; verify identity and whether an asset is missing'
    return 1, 'unclassified', 'Not recognized as an equipment row; check whether it is a note or a missed asset'



def duplicate_evidence(raw_data, conflicts):
    groups = defaultdict(list)
    for row in conflicts:
        if row.get('duplicate_group'):
            groups[row['duplicate_group']].append(row)
    pairs = {key: sorted(rows, key=lambda row:row['source_row']) for key,rows in groups.items()
             if len(rows)==2 and rows[0]['source_sheet']==rows[1]['source_sheet']}
    wanted = {(row['source_sheet'],row['source_row']) for rows in pairs.values() for row in rows}
    cells = defaultdict(dict)
    for cell in raw_data['Source Cells']:
        key = (cell['source_sheet'],cell['source_row'])
        if key in wanted:
            col = re.sub(r'\d+$','',cell['source_cell'])
            cells[key][col] = cell
    headings = {(row['source_sheet'],row['source_column']):row['source_heading']
                for row in raw_data['Field Map'] if row.get('source_heading')}
    result = {}
    for key, rows in pairs.items():
        sheet=rows[0]['source_sheet']
        one,two=(cells[(sheet,row['source_row'])] for row in rows)
        differences=[]
        def evidence(cell):
            return (cell.get('original_value'),cell.get('original_annotation')) if cell else (None,None)
        for col in sorted(one.keys()|two.keys(),key=lambda col:(len(col),col)):
            label=headings.get((sheet,col),f'Column {col}')
            if re.sub(r'[^a-z0-9]','',label.casefold()) in ('sn','sno','no','serialnumber'):
                continue
            left,right=one.get(col),two.get(col)
            if evidence(left)==evidence(right):
                continue
            values=[]
            for cell,row in zip((left,right),rows):
                raw=cell.get('original_value') if cell else None
                text='Blank' if raw is None else str(raw)
                values.append({'cell':f"{col}{row['source_row']}",'value':text[:160],
                               'truncated':len(text)>160,'has_annotation':bool(cell and cell.get('original_annotation'))})
            important=bool(re.search(r'last|next|date|status|service|location|tag|asset number',label,re.I))
            differences.append((not important,{'label':label,'values':values}))
        differences.sort(key=lambda item:item[0])
        result[key]={'count':len(differences),'fields':[diff for _,diff in differences[:8]]}
    return result

def first_import_preflight(data, metadata, raw_data=None):
    source_by_asset, unclassified, reviews, inspections = (defaultdict(list) for _ in range(4))
    for cell in data['Source Cells']:
        if cell.get('asset_id'):
            source_by_asset[cell['asset_id']].append(cell)
        if cell.get('row_role') == 'unclassified':
            unclassified[(cell['source_sheet'], cell['source_row'])].append(cell)
    for row in data['Review Items']:
        reviews[row.get('asset_id')].append(row)
    for row in data['Inspection Plan']:
        inspections[row.get('asset_id')].append(row)
    counts, blocking, source_warnings, schedule_flags = Counter(), 0, 0, []
    projected = []
    for row in data['Assets']:
        asset_id = row['asset_id']
        asset = {**row, 'id':asset_id, 'name':row.get('asset_description') or '(unnamed asset)',
                 'family':row.get('asset_family') or 'Unknown', 'record_status':row.get('record_status'),
                 'inspections':inspections[asset_id], 'source_cells':source_by_asset[asset_id], 'review_items':reviews[asset_id]}
        projected.append(asset)
    collisions = identity_findings(projected)
    for row, asset in zip(data['Assets'], projected):
        asset_id = asset['id']
        findings = validate_record(asset) + collisions[asset_id]
        counts.update(f['rule_id'] for f in findings if f['severity']=='blocking')
        blocking += any(f['severity']=='blocking' for f in findings)
        source_warnings += sum(f['severity']=='warning' for f in findings)
        for inspection in inspections[asset_id]:
            raw = str(inspection.get('next_original') or '')
            if (inspection.get('applicable')!='Yes' or inspection.get('next_inspection_month')
                or not inspection.get('next_source_cell')
                or ' '.join(raw.casefold().split()) not in _CHECK_SCHEDULE_SOURCE):
                continue
            schedule_flags.append({'sheet':row['source_sheet'], 'row':row['source_row'],
                                   'cell':inspection['next_source_cell'], 'value':raw[:220],
                                   'asset_name':asset['name'], 'scope':inspection['inspection_type']})

    coverage = []
    for (sheet, row), cells in unclassified.items():
        priority, suggested, reason = coverage_reason(cells)
        excerpt = [{'cell':c['source_cell'], 'value':str(c.get('original_value'))[:220],
                    'truncated':len(str(c.get('original_value')))>220}
                   for c in cells if c.get('original_value') is not None]
        coverage.append({'sheet':sheet, 'row':row, 'reason':reason, 'priority':priority, 'suggested_class':suggested,
                         'cells':excerpt[:6], 'additional_cells':max(0,len(excerpt)-6)})
    coverage.sort(key=lambda row:(row['priority'],row['sheet'],row['row']))
    return {'asset_tab_count':sum(s['role']=='assets' for s in metadata['sheet_summary']),
            'reference_tabs':[{'sheet':s['name'],'rows':s.get('populated_rows',0)}
                              for s in metadata['sheet_summary'] if s['role']=='reference'],
            'coverage_rows':coverage, 'coverage_class_counts':dict(Counter(r['suggested_class'] for r in coverage)), 'assets_with_blockers':blocking,
            'readiness_note':'Projected for the current rows, including shared identifiers. Changing duplicate choices or selected tabs can change this count. Snapshot eligibility is checked again after import.',
            'blocking_findings':dict(counts), 'source_warnings':source_warnings, 'schedule_flags':schedule_flags,
            'duplicate_evidence':duplicate_evidence(raw_data or data,metadata.get('conflicts',[]))}
