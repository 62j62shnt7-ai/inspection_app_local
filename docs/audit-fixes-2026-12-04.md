# December audit fixes: testing and upgrade notes

**Test on a copy first.** Close your current app, export a full recovery package, and keep your original workbook and the current app folder. Extract the candidate ZIP into a different writable folder. Start it with an empty database or a copy of your data; do not point two processes at the same data folder.

## Master import
- Original Excel uploads still select only the cleaned asset tabs by default, even after the master is populated. Review-only tabs are opt-in.
- First-import readiness includes shared-identifier checks. It is a projection until duplicate choices are finalized, not an engineering sign-off.
- Coverage suggestions separate likely notes, sequence-only placeholders, possible equipment and unclassified rows. They do not create assets. The original source and its cell evidence remain available.
- Source dates that say **Out of Scope** ask for an applicability decision, rather than creating a scheduled obligation or a blanket exemption. Explicitly reviewed master scope decisions are protected when you repeat a Merge. Check the saved, prior source and incoming values before accepting other differences.

## Reconciliation
- Use an explicit actual completion date, supported Done evidence, and an unambiguous workbook inspection scope. Historical last and planned dates are reference only.
- Contradictory identifiers or asset descriptions require review. A name match does not establish physical identity. Internal scope is not silently changed to on-stream.
- An earlier explicit next due date is never batch-prepared. Compare it with the saved date, record the engineering basis or report, and select the item individually. This is separate from replacing older actual history, which remains blocked.
- Source scope and final remarks stay separate. The preview identifies mapped and unrecognized populated columns, and retains category values across real Excel merged ranges.

## Recovery and disk space
- Full recovery exports carry only originals referenced by the active master. Database-only recovery warns if the original source files are missing or damaged.
- Full reset previews and removes the app-managed, generated reconciliation workbooks. Independent backups and unrelated original workbooks are retained separately. Save any generated copy you need before resetting.
- New routine automatic backups keep one copy per day for seven days and one copy per week for the previous four calendar weeks, per managed destination. Pruning runs only after a new routine copy has been checked. Manual and pre-change safety copies, files that are not verifiably owned by this app installation, and earlier unclassified files are not automatically deleted.
- **Data & backups → Saved backups** shows the local space used and the size of your selection. To reclaim space now, review older legacy copies and delete only those you no longer need. Independent ZIPs appear under **Manage stored data → Recovery ZIP copies**. Keep a recent full recovery package on a separate drive.

## Test checklist
1. Preview the original master, confirm the cleaned tab scope, and review duplicate decisions and coverage.
2. Test a receipt with confirmed completion and an explicit actual date, a Hold item, a tag conflict and an earlier next due item with authorized engineering evidence.
3. Export a yearly plan and inspect the separate unresolved scope list.
4. Create and restore a full recovery package into a separate disposable folder and check its source archives.
5. Run native Windows x64 launch and import acceptance before using the candidate on the operational master. Linux browser and package tests do not replace that check.
