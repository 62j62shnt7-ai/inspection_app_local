# Reliable master database candidate — 2 November 2026

The app remains a release candidate pending owner and deployment acceptance. See the [application review](application-review.md) for the latest workflow checks and remaining gates. Accumulated source, tests and documentation were committed as `b9ccfa1` before the 2 November full review. No operational database was migrated for that review; existing distribution ZIPs were left uncommitted and untouched.

## Historical full review — 2 November 2026

The [full review](app-review-2026-11-02.md) confirmed **one P1 and eight P2 findings**. The [3 November repair record](app-review-2026-11-02.md#repair-verification--3-november-2026) maps each to a fix and regression test. Before the fix, an unrelated save could clear a newly imported independent inspection concern and change snapshot eligibility. Other findings concern stale mutation previews, duplicate new saves, cleanup restart after destination changes, corrupt-archive/legacy-backup recovery, retained workbook references/reviews and yearly export after reset. See the [fix plan](superpowers/plans/2026-11-02-app-review-fixes.md).

Fresh baseline: **232 Python and 83 Node tests passed, zero skipped**. Python application/tool syntax and all four browser-script syntax checks passed. The disposable 10,000-asset benchmark measured register page/filter at 0.153/0.161 seconds and quality first/warm at 0.344/0.339 seconds on macOS arm64 / Python 3.14.6; this does not establish native Windows performance.

A live disposable browser checked dashboard/quality distinctions, year-only preview/apply/undo, saved snapshot inclusion/exclusion counts, compressed-backup listings and canceled reset preview. The original review tests missed the reproduced failures; the subsequent repair regressions for R1–R9 now pass, subject to the release gates below. Native platform, accessibility, owner and source-content gates below remain open; historical checkpoints do not supersede this assessment.

## Implemented candidate

- Existing original layouts, header validation, tab selection, permanent IDs and optional Import Decisions remain supported. New context conflicts require review. The established EPF/MOP compatibility fallback is preserved.
- Versioned migrations with pre-upgrade backups, non-reusable edit tokens and transactional correction events cover manual writes, imports, reconciliation, clear, bulk corrections and consolidation. Restore refreshes tokens.
- Shared calendar parsing, structural validation, reproducible engineering findings, owner-approved automatic applicability/completeness checks, optional review-by dates without missing/overdue-review flags and missing formula-cache warnings.
- Durable import previews, exact source archives, checksums, row accounting, explicit unclassified-row acknowledgement, restart/resume, previous-source/current/incoming comparison, protection of verified corrections and populated values against incoming blanks, retained linked rows and explicit consolidation aliases.
- Persistent issues, evidence-backed resolutions, field-level verification/history, related-decision invalidation, automatic readiness assessment without mandatory manual verification and immutable named snapshots with a complete exclusion list. Accepted source review decisions drive schedule summaries without rewriting raw source evidence.
- Bulk normalization/set/clear previews, explicit selection across pages, atomic application and guarded compensating reverts.
- Full recovery packages containing database and source archives, semantic metadata validation, checksum validation, complete archive inventories, machine-local backup-status reset on restore and separate local/copy failure states. Default copy destination is `data/recovery-copies/`; it can be changed in the UI.
- Guided import stages, empty-state guidance, active-filter controls, readable verification labels, optional-field disclosure, month pickers, controlled applicability/status inputs, recoverable browser drafts, discard warnings, light/dark/system themes, focus indicators and narrow-screen layout rules.
- Register/quality pagination and one-connection summary reads; detailed source/technical payloads are omitted from register responses. Yearly exports carry scope and omission reasons. Long Excel values use exact continuation/reassembly.

## Evidence

Run `python3 -m unittest discover -s tests` and `node --test tests/*.test.cjs`. Python uses disposable databases. The ordinary sandbox prevents one listening-socket test; it is also run separately with localhost binding permitted. Existing unclosed SQLite warnings were traced to test-owned connections and corrected.

`tools/benchmark_master.py` creates a disposable 10,000-asset database with inspections, notes, technical rows and 200,000 source-cell rows. Timings are local measurements, not a guarantee for every machine. The measured database was about 78 MB. A later regression from calculating the date per record was profiled and removed. The subsequent run measured register page/filter queries at 0.183/0.190 seconds, editor load below the displayed 0.001-second precision, and the quality query at 0.583 seconds cold and 0.575 seconds warm on macOS arm64 / Python 3.14.6. Rerun on the target computer for its results.

`tools/profile_workbook.py` profiles a source without modifying it, imports into a temporary database, exports a full recovery package, restores into another clean directory and compares asset data while ignoring refreshed edit tokens. The available cleaned draft and its SHA-256/profile are recorded in `cleaned-draft-profile-2026-11-02.json`. This is a preliminary compatibility check, not owner sign-off on the original workbook or engineering values.

The browser verification used only synthetic data. It demonstrated the distinction between saved and explicitly verified fields and showed the asset becoming snapshot-eligible after the required checks. It does not establish complete WCAG conformance.

An independent reviewer reproduced six lifecycle defects; regression tests cover their corrections. That reviewer reached its usage limit before delivering a final complete report. Subsequent changes received author review and automated verification, not a completed independent release sign-off.

## Remaining release gates

- Select the exact intended original Master Inspection Plan and agree its expected extraction/issue inventory. Run the documented lifecycle on a disposable copy; do not infer engineering corrections from validation results.
- Observe the owner completing import, cleanup, verification, snapshot and recovery tasks without coaching; fix critical usability failures.
- Complete keyboard/screen-reader, contrast, zoom/reflow and target-size acceptance across the full application. Responsive styling and focus indicators alone do not establish WCAG 2.2 AA.
- Repeat packaged checks on the specific deployment computers, including physical x64 Windows, real printer output and separate-device recovery. The [December checks](application-review.md) covered Windows 11 ARM in Parallels, the Mac launcher, downloads, Chrome PDF printing and disk-image failure tests on macOS.
- Extend interruption/disk-failure testing beyond the covered atomic transactions, stale previews, checksum errors and unavailable-folder cases.
- Complete integration/release review before merging or deploying. Committing this candidate does not constitute deployment, owner acceptance, or an operational migration.

## Rollout and rollback

Close the running app, retain the entire original `data/` folder and create a verified full recovery package before rollout. Start the candidate against a copied data directory first. Migrations create an additional database safety copy. Keep the old application and untouched data copy together for rollback; do not point an older app at an upgraded database. Choose and test an appropriate backup-copy destination before relying on it. All copies are retained until a retention policy is explicitly chosen.

## Historical verification checkpoints

The checkpoints below predate automatic quality criteria version 2. Their zero-eligible inventories describe the former mandatory-verification policy, not the current readiness behavior.

### Original workbook disposable acceptance — 2 November 2026

The requested source was profiled by the app's read-only inspection and then imported through the real app API into a disposable database. Source: `Master Inspection Plan - Updated 25-10-2026.xlsx`, SHA-256 `b91eb5bbabf02b42bbf221bfff5a47e3103744e2553b86f37a6752aaf5254a97`. The original file remained unchanged. The workbook contains 24 recognized tabs, 1,066 extracted asset rows, 1,324 inspection rows, and 28 populated rows not classified as assets (26 on EPFs and 2 on GL Lines). It has 8 incoming identity conflicts in four indistinguishable pairs: Vessels & TKs rows 257–258, FLs rows 100–101, 120–121 and 180–181.

For exercising the downstream lifecycle only, the disposable run retained the 8 ambiguous rows as separate records and acknowledged the 28 unclassified rows. These were test harness choices to avoid dropping source rows; they are **not** owner decisions or engineering identity conclusions. The app imported 1,066 records and reported 2,012 open findings, including 740 source review items. Before owner field verification, 0 assets were eligible and all 1,066 were excluded from a trusted snapshot. A full recovery package restored with matching asset content, and a repeat import had no errors and reused the 8 temporary identity decisions. No engineering values were changed or inferred.

The import UI now exposes **Imported source coverage** under Data & backups for committed batches. It shows sheet names and source row numbers for unclassified rows and links to the exact archived workbook, so potential missed equipment remains reviewable after import. A browser check confirmed the 28 rows and archive link were available. The remaining owner acceptance is to review all 8 identity pairs and 28 unclassified rows, especially whether any EPF rows describe assets to add, and then explicitly resolve/verify the intended data. Until that is done, the disposable run is evidence of workflow behavior, not acceptance of the workbook's engineering content.

- Python: 138 tests ran; 137 passed and the listening-socket test was skipped by the ordinary sandbox. The same socket test then passed separately with localhost binding permitted. No remaining resource warnings appeared in those runs.
- JavaScript: all 62 tests passed.
- Python compilation, JavaScript syntax checks and `git diff --check` passed.
- Browser: synthetic field verification reached eligible status, automatic copy testing reported separate local/copy completion times, light-mode layout was visually corrected and rechecked, and saved-snapshot controls loaded. The original-workbook disposable DB showed the committed coverage panel, all 28 unclassified rows and the exact source archive download link. The header theme toggle and light/dark dashboard, data-quality and import screens were rechecked. Reviewed batch verification was exercised in the browser with disposable records; the full source/field/blocker preview displayed, and no owner verification was applied. Visual proof: `quality-candidate-light.jpg`.
- The copied cleaned-draft profile retained 1,066 assets / 1,324 inspections and found 1,103 open findings. All 1,066 records remained excluded until explicit owner verification. Full-package asset recovery matched while refreshing edit tokens, and the source hash stayed unchanged.

The candidate has not been operationally deployed or independently release-approved. The release gates above remain applicable.

### Month-entry usability increment — 2 November 2026

Inspection last/next months, condition review-by months, and the dashboard's custom through-month filter now share one combined field: type `YYYY-MM` directly or open its attached picker to choose from a 12-month grid under a year heading. There are no separate month/year inputs or day calendar. Blank values stay blank. Editor month changes continue through existing draft persistence, while dashboard filtering does not mark the editor dirty.

Verification: the focused frontend tests, all 66 JavaScript tests, all 146 Python tests (one sandbox socket test skipped), JavaScript syntax check, and `git diff --check` pass. This increment has not received an owner walkthrough or full browser/screen-reader acceptance; those remain release gates.


## Current automatic-quality checkpoint — 2 November 2026

The owner approved exception-based review and automatic snapshot inclusion for entries meeting the agreed criteria. The definitive policy is in [data-contract.md](data-contract.md); its design and implementation record are in [the criteria design](superpowers/specs/2026-11-02-automatic-quality-criteria-design.md) and [the completed plan](superpowers/plans/2026-11-02-automatic-quality-criteria.md). This supersedes the historical mandatory manual-verification eligibility policy above.

- Entries display **Passed checks** or **Needs checking**. Manual field verification remains optional, retains its audit history, and continues to protect verified values against incoming differences.
- Valid overdue dates stay overdue, without becoming data-quality conflicts. Recorded scheduling conditions require no next month or review-by month. Missing locations and blank/Never last dates pass. Missing names/families/plans/applicability, ambiguous dates, chronology errors, duplicate identifiers, and incompatible internal inspections still require checking.
- Generated historical date flags remain source evidence; current checks decide whether a review is needed. Source archive defects are nonblocking warnings. Snapshots preserve warnings, exclusions and accepted exceptions and record `eligibility_basis: automatic_quality_checks` with rules version 3. Previously saved manifests are unchanged.
- A read-only SQLite backup of the operational database, with copied source archives, was assessed in a disposable directory: **1,066 assets, 948 eligible, 118 excluded, 148 open issues**. Issues comprised 97 ambiguous dates, 25 missing schedules, 19 chronology findings, 6 identifier collisions and 1 missing name. These are data-rule results, not engineering certification or owner acceptance.
- Automated verification passed **168 Python tests and 75 Node tests** on macOS. A live disposable browser showed per-entry status badges, condition schedules separated from the attention queue, asset-level blockers visible in review, and valid overdue schedules retained. It saved a snapshot containing two passing examples and two exclusions, with **zero manual verification records**.
- Focused independent review identified two summary inconsistencies: omitted asset-level blockers and technical-field incoming-difference fingerprints evaluated after trimming technical details. Both were fixed with failing-then-passing regression tests; the final focused re-review reported no remaining material findings. This is not a complete release or security sign-off.

No operational data or source workbooks were modified for development. Existing uncommitted UI work was preserved and checked with the combined automated suites. Native Windows execution, full accessibility acceptance, and owner acceptance remain outstanding. Close and reopen the running application, then refresh Data quality to load the new Python criteria.

### Windows request contention follow-up

Asset/import-history reads now share the mutation lock, preventing in-process reads from overlapping writes and restores. Responses are sent after releasing that lock. Aborted/reset connections stop response delivery without attempting a second response or claiming a completed mutation was rolled back. SQLite operational failures produce a controlled 503 response. Regression checks cover read/write exclusion, response lock release, disconnected sockets, and busy responses. Native Windows verification remains outstanding; an external process holding the SQLite file can still cause contention.

### Single-record duplicate review follow-up

The editor now uses explicit month-field labels, so imported review comments mentioning “month” remain text inputs and cannot silently prevent form submission with a date-pattern mismatch. Corrected imported inspection dates resolve matching generated review items on save; a read-only draft preview hides resolved comments in both modal sections. Independent concerns remain open and original values/reasons remain stored. A disposable browser check corrected one last-inspection month, saved without clearing either status, and reopened both tabs with no stale warning. Native Windows UI remains unverified.

### Year-only January batch correction

Data quality now offers a year-grouped preview for last and next inspection fields whose retained source is an exact four-digit year and whose normalized month is blank. The owner-selected convention adds January without changing the year. Existing dates, blanks, other ambiguous values, archived records and inapplicable inspections are skipped. The existing backup, atomic apply, correction journal, revision guards and revert workflow cover the batch; matching generated reviews are reassessed while independent issues remain visible. Disposable browser acceptance covered preview, apply of two dates, retained unrelated ambiguity, empty repeat preview, and undo. Automated verification: 191 Python tests and 77 Node tests passed. Operational data was not modified. Native Windows acceptance remains unverified.

Recovery of a damaged canonical source archive first saves a separate protection package containing the pre-restore database and available damaged evidence, then installs verified package bytes. The supported four-column migration backup is normalized on a disposable copy; saved backup inputs are not rewritten. Synthetic rollback and saved-backup HTTP checks pass; native interruption and Windows acceptance remain outstanding.

Synthetic interchange checks cover deleted and consolidated source identities, retained unassigned reviews and repeated fresh imports. Owner workbook acceptance and native platform checks remain outstanding.

A disposable post-reset browser exported a 2027 yearly workbook whose synthetic inspection row was inspected; HTTP checks rejected the old epoch. Full source suites passed 249 Python and 93 Node tests. This does not complete owner, native-platform, accessibility or interruption acceptance.

The full Python suite included existing import and round-trip cases reading the bundled reference workbook, despite the repair request's synthetic-only test-data constraint. Those cases used disposable databases and outputs; newly added regressions used synthetic data.

### Synthetic verification follow-up — 3 November 2026

The full suite now uses generated workbook inputs and a synthetic packaging reference directory: 250 Python tests passed with ResourceWarnings enabled and an audit guard denying the test process opens under repository `reference/` and `data/`; 93 Node tests passed. No SQLite ResourceWarnings appeared after explicitly closing test-owned connections. The audit guard does not propagate to subprocesses. The generated interchange fixture does not establish compatibility with the owner's actual workbook or replace the previous 1,066-row input check.

An injected ENOSPC during recovery-package writing preserved the existing destination and database and removed the partial file. Real full-disk and power-loss behavior remains unverified. The disposable 10,000-asset benchmark measured register page/filter 0.157/0.162 seconds and quality cold/warm 0.373/0.350 seconds on macOS arm64 / Python 3.14.6; the database was 78.44 MB.

The earlier repair suite and initial follow-up suite also copied the bundled reference workbook into temporary packaging-test output, in addition to the previously disclosed direct reads. That input was only read and temporary output was deleted, but those runs did not satisfy the synthetic-only constraint. The guarded run followed the correction. The owner, native platform, accessibility, actual interruption and rollout gates above remain open.
