import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from inspection_app.server import create_server
from inspection_app.store import Store

class ServerTests(unittest.TestCase):
    def test_local_service_rejects_foreign_origin(self):
        with tempfile.TemporaryDirectory() as tmp:
            try:
                server = create_server(Store(Path(tmp) / 'db.sqlite'))
            except PermissionError as exc:
                self.skipTest('Environment does not permit a listening socket: ' + str(exc))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = 'http://127.0.0.1:%s/api/assets' % server.server_port
            try:
                with urlopen(url) as response:
                    self.assertEqual(json.load(response), [])
                with urlopen('http://127.0.0.1:%s/api/import/history' % server.server_port) as response:
                    self.assertEqual(json.load(response), [])
                request = Request(url, data=b'{}', headers={'Origin':'https://evil.example','Content-Type':'application/json'}, method='POST')
                with self.assertRaises(HTTPError) as failure: urlopen(request)
                self.assertEqual(failure.exception.code, 403)
                failure.exception.close()
            finally:
                server.shutdown(); server.server_close(); thread.join()

    def test_console_reports_import_preview_stale_apply_and_success(self):
        import re
        from synthetic_workbook import make_workbook
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture, asset_id = make_workbook(root)
            store = Store(root / 'master.sqlite')
            logs = []
            server = create_server(store, diagnostics=logs.append, verbose=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = 'http://127.0.0.1:%s' % server.server_port
            try:
                with urlopen(url + '/') as response:
                    token = re.search(rb'name="app-token" content="([^"]+)"', response.read())[1].decode()

                def post(endpoint, payload, content_type='application/json'):
                    raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                    with urlopen(Request(url + '/api/import/' + endpoint, data=raw, headers={
                        'X-App-Token': token, 'Content-Type': content_type,
                    })) as response:
                        return json.load(response)

                preview = post('preview', fixture.read_bytes(), 'application/octet-stream')
                post('inspect', fixture.read_bytes(), 'application/octet-stream')
                with self.assertRaises(HTTPError) as stale:
                    post('apply', {'token': preview['token']})
                self.assertEqual(stale.exception.code, 400)
                self.assertIn('stale', stale.exception.read().decode())
                stale.exception.close()
                with self.assertRaises(KeyError): store.get_asset(asset_id)
                fresh = post('preview', fixture.read_bytes(), 'application/octet-stream')
                self.assertEqual(post('apply', {'token':fresh['token']})['imported'], 1)
                self.assertEqual(store.get_asset(asset_id)['name'], 'Synthetic line')
                log = '\n'.join(logs)
                self.assertIn('Preview import: started', log)
                self.assertIn('Apply import: HTTP 400', log)
                self.assertIn('Saving the pre-import safety backup', log)
                self.assertIn('Apply import: HTTP 200', log)
                self.assertNotIn(token, log)
                self.assertNotIn('Synthetic line', log)
            finally:
                server.shutdown();server.server_close();thread.join()
