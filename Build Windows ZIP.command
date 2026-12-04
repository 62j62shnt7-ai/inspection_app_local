#!/bin/bash
# Finder-compatible entry point; the Python packager determines the release contents.
set -euo pipefail

repo="$(cd -- "$(dirname -- "$0")" && pwd -P)"
packager="$repo/tools/package_windows.py"
cache="${WINDOWS_BUILD_CACHE:-$HOME/Library/Caches/Local Master Inspection Plan/windows-x64}"
out="${WINDOWS_BUILD_OUTPUT:-$repo/dist/windows}"
offline=0

usage() {
    printf '%s\n' 'Build Windows ZIP.command [--offline]' \
        'Build an offline Windows x64 app ZIP from this checkout.' \
        'Optional: set WINDOWS_BUILD_CACHE or WINDOWS_BUILD_OUTPUT to an alternate folder.'
}
while [[ $# -gt 0 ]]; do
    case "$1" in
        --offline) offline=1 ;;
        --help|-h) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

if [[ ! -f "$packager" ]]; then
    printf '%s\n' 'Put this command beside app.py in the inspection_app_local checkout.' >&2
    exit 1
fi
if ! command -v python3 >/dev/null || ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
    printf '%s\n' 'Python 3.11 or later is required on this Mac to build the ZIP. The Windows PC does not need Python installed.' >&2
    exit 1
fi

mkdir -p -- "$cache" "$out"
cache="$(cd -- "$cache" && pwd -P)"
out="$(cd -- "$out" && pwd -P)"
work="$(mktemp -d "${TMPDIR:-/tmp}/inspection-win-build.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT

checksum_matches() {
    python3 - "$packager" "$1" "$2" <<'PY'
import hashlib
from pathlib import Path
import runpy
import sys

tool = runpy.run_path(sys.argv[1])
path = Path(sys.argv[2])
key = sys.argv[3]
expected = tool['RUNTIME_SHA256'] if key == 'runtime' else tool['WHEELS'][key][2]
if path.is_symlink() or not path.is_file():
    sys.exit(1)
with path.open('rb') as source:
    sys.exit(hashlib.file_digest(source, 'sha256').hexdigest() != expected)
PY
}

obtain() {
    local key="$1" url="$2" name
    name="${url##*/}"
    if checksum_matches "$cache/$name" "$key"; then
        printf 'Using verified %s\n' "$name"
        return
    fi
    if [[ "$offline" == 1 ]]; then
        printf 'No verified cached copy of %s. Run again without --offline.\n' "$name" >&2
        return 1
    fi
    printf 'Downloading %s\n' "$name"
    curl --fail --show-error --location --proto '=https' --proto-redir '=https' --retry 2 \
        --connect-timeout 20 --max-time 300 --output "$work/$name" "$url"
    if ! checksum_matches "$work/$name" "$key"; then
        printf 'Checksum failed for %s; no ZIP was created.\n' "$name" >&2
        return 1
    fi
    # Publish only after verification. The destination is a dedicated download cache.
    local cache_tmp
    cache_tmp="$(mktemp "$cache/.download.XXXXXXXX")"
    if ! cp -- "$work/$name" "$cache_tmp" || ! mv -f -- "$cache_tmp" "$cache/$name"; then
        rm -f -- "$cache_tmp"
        return 1
    fi
}

obtain runtime 'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip'
obtain openpyxl 'https://files.pythonhosted.org/packages/c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl'
obtain et_xmlfile 'https://files.pythonhosted.org/packages/c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl'

release="$(mktemp -d "$out/$(date +%Y%m%d-%H%M%S).XXXXXXXX")"
zip="$release/Inspection-App-Windows-x64.zip"
python3 -B "$packager" --runtime-zip "$cache/python-3.14.10-embed-amd64.zip" \
    --wheel-dir "$cache" --output "$work/staging" --zip "$zip"
printf '\nReady: %s\nOn Windows, extract the complete ZIP and run Start Inspection App.bat.\n' "$zip"
if [[ "$(uname -s)" == Darwin ]]; then
    open -R "$zip" || true
fi
