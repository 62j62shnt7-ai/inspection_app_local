# Inspection app review · 18 December 2026

This release candidate still requires owner acceptance. Testing used temporary directories, synthetic workbooks and isolated copies of existing records. Operational data, original workbooks and backups stayed unchanged. Automatic eligibility still follows [rules version 3](data-contract.md). Saving an edit or importing a workbook does not verify any field.

## What changed for users

| Task | Previous difficulty | Current behavior |
| --- | --- | --- |
| Start a register | An empty dashboard left users looking for the import or recovery controls. | Choose import, manual entry or recovery directly. A failed workbook selection clears the old preview. |
| Find and correct an issue | Searching for a visible asset name or tag could miss it. Exclusions and issues shared page controls. | Search by name, tag, location, field or problem. Open the relevant editor section. Review exclusions independently of issue filters. |
| Review selected assets | A delayed preview could describe a selection that had since changed. | The app discards obsolete previews and guards repeated submissions. Evidence and confirmation are still required. |
| Share a filtered list | The register opened the full editable workbook workflow. CSV used separate browser filtering. | Filtered Excel and CSV use the register's search, filters, grouping and sort order across all pages. More exports opens the editable workbook workflow. |
| Plan a year | A long table made busy months hard to find. Earlier dates and technical details could be missing from Excel. | Jump directly to a month. Earlier inspections have their own count and report sheet. The source sheets retain technical details. Printing and downloads include every page. |
| Change reconciliation files | Previous results and filters could be confused with the next workbook. | The pending file and active review are identified separately. Successful replacement resets the filters. |
| Protect data | A local backup success message could hide a failed recovery copy. | Manual backup reports both outcomes. Snapshot deletion is visually distinct from download. |

## Checks completed

- Python and Node suites passed with 467 and 150 tests respectively. The suites cover import and export, identity, review and verification, storage, cleanup, recovery, date handling, local HTTP and browser logic.
- In Chrome, 155 synthetic assets yielded 84 eligible records and 71 exclusions. The saved snapshot included both sets even after searching and paging. A simulated failed quality query recovered on refresh. A delayed verification preview was discarded after deselection.
- The annual plan contained 183 inspections for the year and 28 earlier inspections. All 211 combinations of month, asset name and inspection type matched between Excel and CSV. The seven-page print PDF had the same monthly counts. Filtered register Excel and CSV had the same 26 asset IDs in the same order.
- A recovery ZIP downloaded from the app restored 155 assets to a separate temporary database. The independent test folder was on the same machine. This exercise does not establish protection against device loss.
- Chrome and WebKit passed 64 screen and viewport checks each, including widths of 320, 375, 768 and 1440 pixels. A separate axe scan found no automated violations across 16 views in two themes after the month-button labels were corrected. These checks cover a sample of the interface.
- The packaged Mac launcher and Windows batch file both passed an isolated startup, duplicate instance rejection, asset save, restart, backup, recovery download and filtered Excel download. Windows 11 ARM in Parallels used the packaged x64 Python 3.14.10 runtime. A Windows path error in the embedded interpreter configuration was reproduced and fixed.
- A disposable copy of the archived original workbook matched the checksum in the November review. The current preview flagged ten incoming rows for identity review and 28 unclassified rows. The drill kept those ten rows separate to exercise downstream workflows. That test choice does not resolve any actual ambiguity. The imported snapshot and source evidence survived recovery. An unchanged full Excel export returned zero changes, conflicts or errors.
- A separate isolated database copy passed SQLite integrity and source checksum checks. Recovery reproduced the asset records, field verification, snapshots, baselines, audit events, aliases and import history after excluding fresh edit versions. The unchanged full Excel workbook reopened without unexpected changes.
- On macOS a private fixed-size disk image was filled, remounted read-only and disconnected. Local backup succeeded and the previously written recovery package stayed valid when the second copy failed. An interrupted SQLite transaction rolled back. The app now cleans up incomplete uploads and reports storage failures in the browser. The backup chooser rejects a folder selection made across a working-data reset.
- A single local run of `python3 tools/benchmark_master.py` with 10,000 synthetic assets took 159 ms for the register page, 168 ms for filtering and 383 ms for the initial quality scan. These are backend timings. Large workbook export time, memory use and target hardware still need measurement.

## Repeat the checks from a source checkout

Run `python3 -m unittest discover -s tests` and `node --test tests/*.test.cjs` for the standard suites. With Chrome installed and the Node `playwright` module available to Node, run `python3 tools/check_browser.py` for an additional browser test. It starts its own loopback server on a free port, creates synthetic records, exercises the workflows, checks downloads and restores a package. All test data lives inside a temporary directory. Playwright is only needed for this developer check.

## Highest-priority acceptance work

1. **Validate a representative workbook with the owner.** Work in an isolated copy. Reconcile populated rows by tab and permanent ID, check ambiguous matches and verified corrections, and sample technical details, monthly totals, earlier inspections and exclusion reasons against the source.
2. **Test on the actual deployment computers.** Include physical Windows x64, a separately stored backup and the intended printer. Exercise the single-instance lock, close and reopen after edits, test an unavailable backup destination, then restore a separately stored package into a clean test directory. Compare IDs, source archives, audit history, verification evidence and snapshots.
3. **Observe an inspector completing common tasks.** Ask them to find an overdue asset, record a correction, explain a snapshot exclusion, and export a filtered plan without coaching. Repeat with keyboard navigation, zoom and an assistive reader. Record wrong turns and any task they cannot complete.
4. **Expand browser coverage.** Run the browser regression check in CI. Add approved visual baselines and the import conflict and recovery failure flows.

In the source checkout the [acceptance checklist](reliable-database-acceptance.md) and [November repair record](app-review-2026-11-02.md#repair-verification--3-november-2026) give further context. This review does not certify inspection decisions or regulatory compliance.
