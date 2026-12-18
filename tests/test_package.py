import ast
import hashlib
from pathlib import Path, PureWindowsPath
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from tools import package_windows as package


class PackageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.fixture = self.root / 'embedded.zip'
        with ZipFile(self.fixture, 'w') as archive:
            for name in ('python.exe', 'python314.dll', 'python314.zip', 'python314._pth'):
                archive.writestr(name, b'synthetic runtime (not executable)')
        self.sha = hashlib.sha256(self.fixture.read_bytes()).hexdigest()

    def build(self, folder='output', **options):
        with patch.object(package, 'RUNTIME_SHA256', self.sha):
            return package.build(self.fixture, self.root / folder, **options)

    def test_runtime_dependency_closure_is_in_release_allowlist(self):
        # The source allowlist intentionally ignores arbitrary files. If a new
        # first-party dependency is introduced, fail before shipping a broken ZIP.
        for name in package.SOURCES:
            if name != 'app.py' and not (name.startswith('inspection_app/') and name.endswith('.py')):
                continue
            for n in ast.walk(ast.parse((package.ROOT / name).read_bytes())):
                if isinstance(n, ast.ImportFrom) and (n.level == 1 or (n.module or '').startswith('inspection_app.')):
                    deps = [n.module] if n.module else [a.name for a in n.names]
                elif isinstance(n, ast.ImportFrom) and n.module == 'inspection_app':
                    deps = [a.name for a in n.names]
                elif isinstance(n, ast.Import):
                    deps = [a.name for a in n.names if a.name.startswith('inspection_app.')]
                else:
                    continue
                for dep in deps:
                    member = 'inspection_app/' + dep.removeprefix('inspection_app.').replace('.', '/') + '.py'
                    self.assertIn(member, package.SOURCES, f'{name} imports a missing release module: {dep}')

    def test_wrong_runtime_is_rejected_without_partial_output(self):
        with self.assertRaisesRegex(ValueError, 'Wrong Windows runtime'):
            package.build(self.fixture, self.root / 'output')
        self.assertFalse((self.root / 'output').exists())
        self.assertEqual(list(self.root.glob('.inspection-build-*')), [])

    def test_preserves_existing_or_stale_output_instead_of_reusing_it(self):
        output = self.root / 'output'
        (output / 'data').mkdir(parents=True)
        existing = output / 'data' / 'inspection_plan.db'
        existing.write_bytes(b'keep')
        with self.assertRaisesRegex(ValueError, 'new output'):
            self.build()
        self.assertEqual(existing.read_bytes(), b'keep')
        self.assertFalse((output / 'app.py').exists())

    def test_clean_source_with_installed_pins_and_no_reference_or_vendor(self):
        source = self.root / 'checkout'
        for name in package.SOURCES:
            path = source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(package.ROOT / name, path)
        self.assertFalse((source / 'runtime').exists())
        self.assertFalse((source / 'reference').exists())
        with patch.object(package, 'ROOT', source):
            release = self.build('تطبيق Inspection')
        runtime = release.path / 'runtime/windows'
        pth = (runtime / 'python314._pth').read_text()
        # Embedded CPython 3.14 on Windows resolves "../.." to runtime, one level too low.
        self.assertIn(r'..\..', pth.splitlines())
        self.assertIn(r'Lib\site-packages', pth.splitlines())
        paths = [runtime.joinpath(*PureWindowsPath(line).parts).resolve() for line in pth.splitlines() if line and not line.startswith('import ')]
        for mod in ('inspection_app', 'openpyxl', 'et_xmlfile'):
            self.assertTrue(any((path / mod / '__init__.py').is_file() for path in paths), mod)
        # Only source and copied dependencies, never host site-packages. Exercise
        # the entry point on the host; this is not native Windows verification.
        run = subprocess.run([sys.executable, '-I', '-S', '-B', '-c',
            "import sys,runpy; sys.path.insert(0,sys.argv[2]); sys.argv=[sys.argv[1],'--help']; "
            "runpy.run_path(sys.argv[0],run_name='__main__')",
            str(release.path / 'app.py'), str(runtime / 'Lib/site-packages')],
            cwd=self.root, capture_output=True, text=True, timeout=30)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('Local Master Inspection Plan', run.stdout)

    def test_release_excludes_operational_files_and_is_byte_reproducible(self):
        source = self.root / 'checkout'
        for name in package.SOURCES:
            dest = source / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(package.ROOT / name, dest)
        for fake in ('reference/operating.xlsx', 'inspection_app/stale.py', 'static/profile.json',
                     'tests/draft.csv', 'tools/backup.zip', 'data/inspection_plan.db'):
            path = source / fake
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'unrelated private fixture')
        with patch.object(package, 'ROOT', source):
            release = self.build()
        # Even late untracked contents in the staged folder are not archived.
        (release.path / 'static/operations.xlsx').write_bytes(b'fake workbook')
        first = package.create_zip(release, self.root / 'release.zip')
        with ZipFile(first) as archive:
            members = {n.split('/', 1)[1] for n in archive.namelist()}
            self.assertEqual(members, set(release.manifest))
            self.assertIn('inspection_app/legacy_layouts.json', members)
            self.assertFalse(any('stale.py' in n or Path(n).suffix in {'.db', '.xlsx', '.csv'}
                                 for n in members))
        second = package.create_zip(self.build('second'), self.root / 'second.zip')
        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertEqual(first.with_suffix('.zip.sha256').read_text().split()[0],
                         hashlib.sha256(first.read_bytes()).hexdigest())
        with self.assertRaisesRegex(ValueError, 'new ZIP'):
            package.create_zip(release, first)

    def test_failed_zip_write_does_not_leave_partial_archive_or_checksum(self):
        release = self.build()
        target = self.root / 'interrupted.zip'
        with patch('tools.package_windows.shutil.copyfileobj', side_effect=OSError('write failed')):
            with self.assertRaisesRegex(OSError, 'write failed'):
                package.create_zip(release, target)
        self.assertFalse(target.exists())
        self.assertFalse(target.with_suffix('.zip.sha256').exists())

    def test_corrupted_wheel_or_modified_staging_is_not_released(self):
        (self.root / package.WHEELS['openpyxl'][1]).write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError, 'Wrong SHA-256'):
            self.build(wheel_dir=self.root)
        self.assertFalse((self.root / 'output').exists())
        release = self.build()
        (release.path / 'static/index.html').write_bytes(b'different')
        with self.assertRaisesRegex(ValueError, 'modified'):
            package.create_zip(release, self.root / 'wrong.zip')
        self.assertFalse((self.root / 'wrong.zip').exists())
