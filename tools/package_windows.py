"""Build an offline Windows x64 release, never from a running app folder."""
import argparse
import base64
import hashlib
import importlib.metadata as metadata
from dataclasses import dataclass
from pathlib import Path
import shutil
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
RUNTIME_SHA256 = '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'
WHEELS = {
    'openpyxl': ('3.1.5', 'openpyxl-3.1.5-py2.py3-none-any.whl',
                 '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2'),
    'et_xmlfile': ('2.0.0', 'et_xmlfile-2.0.0-py3-none-any.whl',
                   '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa'),
}
# Explicit source paths, never entire working directories. Keep this list in
# step with new runtime modules, UI assets and synthetic regression tests.
SOURCES = (
    'app.py', 'Start Inspection App.bat', 'README.md', 'requirements-windows.txt',
    'tools/bootstrap_windows.ps1', 'tools/package_windows.py',
    'tools/check_browser.py', 'tools/check_browser.cjs',
    'docs/application-review.md', 'docs/excel-workflows.md', 'docs/data-contract.md',
    'tools/profile_workbook.py', 'tools/benchmark_master.py', 'docs/audit-fixes-2026-12-04.md',
)
SOURCES += tuple('inspection_app/' + name for name in """
__init__.py annual_excel.py backups.py backup_retention.py cleanup.py compression_maintenance.py consolidation.py
excel_io.py excel_style.py exports.py folder_picker.py import_batches.py import_identity.py
import_preflight.py imports.py legacy.py legacy_layouts.json lock.py migrations.py months.py
mutations.py payloads.py quality.py reconciliation.py recovery.py register.py server.py scope.py
store.py validation.py
""".split())
SOURCES += tuple('static/' + name for name in """
app.js cleanup.js excel.js index.html quality.js reconciliation.js style.css workspace.js
""".split())
SOURCES += tuple('tests/' + name for name in """
cleanup.test.cjs excel.test.cjs frontend.test.cjs quality.test.cjs reconciliation.test.cjs
synthetic_workbook.py test_annual_excel.py test_backup.py test_backup_retention.py test_browser_summary.py test_bulk_performance.py
test_century_batch.py test_cleanup.py test_clear.py test_compressed_backups.py
test_compression_maintenance.py test_consolidation.py test_date_review_reason.py
test_date_review_visibility.py test_excel_compressed_field_map.py test_excel_http.py
test_excel_io.py test_folder_picker.py test_http.py test_http_inprocess.py test_import.py
test_import_batches.py test_import_resolution.py test_legacy_import.py test_lock.py
test_master_scope_audit.py test_migrations.py test_month_year_batch.py test_months.py test_mutations.py
test_named_year_batch.py test_package.py test_payload_compression.py test_payload_integration.py
test_quality.py test_quality_criteria.py test_reconciliation.py test_recovery.py test_register.py
test_review_resolution.py test_roundtrip.py test_startup.py test_store.py test_validation.py
test_windows_compatibility.py test_year_only_batch.py windows_io.py
""".split())


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _package_file(name, module, version):
    """Only the distribution's Python sources and its portable metadata."""
    path = Path(name)
    return (len(path.parts) > 1 and path.parts[0] == module and path.suffix == '.py') or (
        len(path.parts) == 2 and path.parts[0] == f'{module}-{version}.dist-info' and
        path.name in {'METADATA', 'WHEEL', 'top_level.txt', 'AUTHORS.txt',
                      'LICENCE.rst', 'LICENCE.python'})


@dataclass
class Release:
    path: Path
    # This manifest originates in the same build, never in user-controlled output.
    manifest: dict


def build(runtime_zip, output, wheel_dir=None):
    """Build in a fresh staging directory; a failed build cannot modify user data."""
    output = Path(output).absolute()
    if output.exists() or output.is_symlink():
        raise ValueError('Choose a new output folder; never reuse an extracted app or data folder')
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest = {}
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.inspection-build-') as scratch:
        stage = Path(scratch) / 'app'
        stage.mkdir()

        def add(name, data):
            parts = name.split('/')
            if (not all(parts) or any(p in {'.', '..'} for p in parts) or
                    any(c in name for c in ('\\', ':', '\x00')) or name in manifest):
                raise ValueError(f'Invalid release member: {name}')
            path = stage.joinpath(*parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            manifest[name] = _sha(data)

        for name in SOURCES:
            source = ROOT / name
            if source.resolve() != ROOT.resolve() / name or not source.is_file():
                raise ValueError(f'Missing or linked release source: {name}')
            add(name, source.read_bytes())

        base = 'runtime/windows/'
        packages = base + 'Lib/site-packages/'
        runtime_zip = Path(runtime_zip)
        # Hash and extract using the same open file, pinned to the Windows launcher.
        with runtime_zip.open('rb') as handle:
            if _sha(handle.read()) != RUNTIME_SHA256:
                raise ValueError('Wrong Windows runtime: expected the pinned Python 3.14.10 x64 embed ZIP')
            with ZipFile(handle) as archive:
                for item in archive.infolist():
                    if not item.is_dir():
                        data = archive.read(item)
                        if item.filename == 'python314._pth':
                            data = b'python314.zip\n.\n..\\..\nLib\\site-packages\nimport site\n'
                        add(base + item.filename, data)
        required = ('python.exe', 'python314.dll', 'python314.zip', 'python314._pth')
        if not all(base + name in manifest for name in required):
            raise ValueError('Incomplete embedded runtime')

        for module, (version, filename, sha) in WHEELS.items():
            if wheel_dir is not None:
                with (Path(wheel_dir) / filename).open('rb') as handle:
                    if _sha(handle.read()) != sha:
                        raise ValueError(f'Wrong SHA-256 for {filename}')
                    with ZipFile(handle) as archive:
                        for item in archive.infolist():
                            if not item.is_dir() and _package_file(item.filename, module, version):
                                add(packages + item.filename, archive.read(item))
            else:
                # A normal pip installation is sufficient: no ignored vendor
                # folder, reference workbook or platform-specific host libraries.
                dist = metadata.distribution(module)
                if dist.version != version or not dist.files:
                    raise ValueError(f'Install {module}=={version} from requirements-windows.txt or use --wheel-dir')
                for item in dist.files:
                    if _package_file(item.as_posix(), module, version):
                        add(packages + item.as_posix(), Path(dist.locate_file(item)).read_bytes())
            # Build an accurate portable RECORD (do not copy host-specific
            # INSTALLER, .pyc, or paths to files excluded from the release).
            record = f'{module}-{version}.dist-info/RECORD'
            lines = []
            for name, digest in sorted(manifest.items()):
                rel = name[len(packages):]
                if name.startswith(packages) and _package_file(rel, module, version):
                    encoded = base64.urlsafe_b64encode(bytes.fromhex(digest)).decode().rstrip('=')
                    lines.append(f'{rel},sha256={encoded},{(stage / name).stat().st_size}\n')
            add(packages + record, (''.join(lines) + f'{record},,\n').encode('utf-8'))
            if packages + module + '/__init__.py' not in manifest:
                raise ValueError(f'Incomplete distribution: {module}')

        add(base + '.embedded-runtime', b'Python 3.14.10 embeddable x64\n')
        # The application creates data/ itself, never include an existing folder.
        stage.rename(output)
    return Release(output, manifest)


def create_zip(release, zip_path):
    """Archive only byte-verified generated members, using stable ZIP metadata."""
    zip_path = Path(zip_path).absolute()
    checksum = zip_path.with_suffix(zip_path.suffix + '.sha256')
    if (zip_path.exists() or checksum.exists() or zip_path.is_symlink() or
            checksum.is_symlink() or release.path.resolve() in zip_path.resolve().parents):
        raise ValueError('Choose a new ZIP outside the build folder')
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=zip_path.parent, prefix='.inspection-zip-') as scratch:
        temp = Path(scratch) / 'release.zip'
        with ZipFile(temp, 'w', compression=ZIP_DEFLATED) as archive:
            for name, digest in sorted(release.manifest.items()):
                path = release.path / name
                if path.resolve() != release.path.resolve() / name:
                    raise ValueError(f'Build member replaced with link: {name}')
                data = path.read_bytes()
                if _sha(data) != digest:
                    raise ValueError(f'Build member modified: {name}')
                info = ZipInfo('Local Master Inspection Plan Windows/' + name, (2020, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=6)
        # Reserve both destination names exclusively. If publishing fails, only
        # remove files we created; never remove a previously existing release.
        created = []
        try:
            with zip_path.open('xb') as out:
                created.append(zip_path)
                with checksum.open('x', encoding='ascii') as check:
                    created.append(checksum)
                    with temp.open('rb') as src:
                        shutil.copyfileobj(src, out)
                    check.write(f'{_sha(temp.read_bytes())}  {zip_path.name}\n')
        except BaseException:
            for path in reversed(created):
                path.unlink(missing_ok=True)
            raise
    return zip_path


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime-zip', required=True, type=Path)
    parser.add_argument('--wheel-dir', type=Path, help='Directory of official, hash-pinned spreadsheet wheels')
    parser.add_argument('--output', required=True, type=Path, help='New staging folder (must not exist)')
    parser.add_argument('--zip', type=Path, help='Optional new release ZIP outside staging')
    args = parser.parse_args()
    release = build(args.runtime_zip, args.output, args.wheel_dir)
    if args.zip:
        print(create_zip(release, args.zip))
