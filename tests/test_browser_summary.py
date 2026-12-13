import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from inspection_app.register import browser_summary, matches_summary, query_register, read_browser_remarks, read_summaries
from inspection_app.store import Store


class BrowserOverviewTests(unittest.TestCase):
    def test_inspection_review_filter_excludes_asset_only_issues(self):
        filters = {'due': 'inspectionReview', 'current': '2026-12'}
        asset = {'quality_status': 'Needs checking'}
        self.assertFalse(matches_summary(asset, filters))
        for applicable, status, expected in [
            ('Review', '', True),
            ('Yes', 'Review', True),
            ('Yes', 'Passed checks', False),
            ('No', 'Review', False),
        ]:
            with self.subTest(applicable=applicable, status=status):
                asset['inspections'] = [{'applicable': applicable, 'review_status': status}]
                self.assertEqual(matches_summary(asset, filters), expected)

    def test_overview_excludes_evidence_payload_but_preserves_schedule_and_separately_reads_remarks(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / 'db.sqlite')
            saved = store.save_asset(None, {
                'name': 'North audit line', 'family': 'Flowline',
                'record_status': 'Active', 'tag_original': 'NW-42',
                'inspections': [{'inspection_type': 'OSI', 'applicable': 'Yes',
                                 'last_inspection_month': '2026-01', 'next_inspection_month': '2027-01'}],
                'notes': [{'note_text': 'Preserve original history', 'note_type': 'Remark',
                           'source_sheet': 'Source'}],
                'source_cells': [{'original_value': 'Original source cell'}],
            }, None)
            with closing(sqlite3.connect(store.db_path)) as conn:
                full, = read_summaries(conn)
                compact = browser_summary(full)
                remarks = read_browser_remarks(conn)
            self.assertNotIn('notes', compact)
            self.assertNotIn('source_cells', compact)
            self.assertEqual(compact['tag_original'], 'NW-42')
            self.assertEqual(compact['inspections'][0]['next_inspection_month'], '2027-01')
            self.assertEqual(remarks, {saved['id']: [{'note_text': 'Preserve original history',
                                                    'note_type': 'Remark'}]})
            page = query_register(store, {'search': 'NW 42', 'compact': True})
            self.assertEqual(page['total'], 1)
            self.assertEqual(page['rows'][0], compact)
            self.assertEqual(store.get_asset(saved['id'])['source_cells'][0]['original_value'],
                             'Original source cell')
