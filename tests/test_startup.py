import contextlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import app


class StartupTests(unittest.TestCase):
    def test_no_browser_starts_with_an_isolated_directory_without_opening_a_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch('sys.argv',['app.py','--data',tmp,'--port','0','--no-browser']), \
                    patch('app.create_server') as create, patch('app.threading.Timer') as timer, \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(app.main(),0)
                timer.assert_not_called()
                create.return_value.serve_forever.assert_called_once()
                create.return_value.server_close.assert_called_once()
                self.assertTrue((Path(tmp)/'inspection_plan.db').is_file())

    def test_unwritable_data_directory_reports_error_without_traceback(self):
        with patch('sys.argv', ['app.py']), patch.object(Path, 'mkdir', side_effect=PermissionError('Access denied')):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(app.main(), 1)
            self.assertIn('Unable to start', output.getvalue())

    def test_startup_error_survives_legacy_windows_console_encoding(self):
        with tempfile.TemporaryDirectory() as tmp:
            raw = io.BytesIO()
            output = io.TextIOWrapper(raw, encoding='ascii')
            with patch('sys.argv', ['app.py', '--data', tmp]), patch('app.data_lock', side_effect=OSError('Access denied: تفتيش')):
                with contextlib.redirect_stdout(output):
                    self.assertEqual(app.main(), 1)
            output.flush()
            self.assertIn(b'Unable to start', raw.getvalue())

    def test_unavailable_default_copy_folder_does_not_prevent_local_app_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp)/'recovery-copies').write_text('Not a folder')
            server=type('Server',(),{'server_port':8766,'serve_forever':lambda self:None,'server_close':lambda self:None})()
            output=io.StringIO()
            with patch('sys.argv',['app.py','--data',tmp]),patch('app.create_server',return_value=server),patch('app.threading.Timer'),contextlib.redirect_stdout(output):
                self.assertEqual(app.main(),0)
            self.assertIn('backup',output.getvalue().lower())
