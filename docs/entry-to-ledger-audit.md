# Entry-to-ledger reconciliation audit
can
**Status:** A recurring-deposit goal opt-in bug was found and fixed. The captured screenshot is test evidence from an isolated Playwright run, not a production account or production database.

## Evidence

![Ledger entry reconciliation browser capture](bug-evidence/entry-ledger-transfer-flow.png)

The screenshot was captured by Playwright after the test created an income entry and a transfer. The transaction list shows both entries. The transfer row presents the source and destination account names; it does not show the free-form note. The test originally expected that note to appear in the list, which was an incorrect test assumption, not a missing or broken transaction.

## Reconciliation checked

Using an isolated seeded account, the end-to-end flow verified:

- Expense of ₹25: account balance moved from ₹1,000 to ₹975, and the transaction appeared in the ledger.
- Editing the expense to ₹8: balance moved to ₹992.
- Deleting the expense: balance returned to ₹1,000 and the row was removed.
- Income of ₹40: balance moved to ₹1,040 and the income appeared in the ledger.
- Transfer of ₹15 from Reconciliation to Savings: source ended at ₹1,025 and destination at ₹1,25,015, with the transfer row visible.

## Confirmed application bug\n\n**RD goal tracking ignored the user opt-in.** The API created a linked goal automatically for every scheduled recurring deposit, even when the user opted out or did not provide the tracking option. Turning tracking off could fail to remove that auto-created goal, and manually linked goals could be treated as deposit-managed. Fixed in `server/src/controllers/holdingController.ts`: goal creation now requires explicit `trackAsGoal: true`; explicit false unlinks/removes it safely; unrelated edits only sync an already managed goal. Hand-linked goals remain user-owned.\n\n## Findings and fixes

1. **Test maintenance — deposit/recurring deposit flows:** refreshed stale selectors and form expectations to match current UI.
2. **Test maintenance — statement import flows:** updated the test to match current import review behavior.
3. **Test maintenance — responsive route coverage:** added Stocks, Funds, Insights, and Notifications to the phone overflow sweep.
4. **Test maintenance — settings flows:** updated the IDFC workbook wording and email input targeting.
5. **Added reconciliation coverage:** added `tests/src/e2e/ledger-reconciliation.e2e.ts` to verify expense create/edit/delete, income, transfer, transaction rows, and API account balances end to end.

The first Vitest run exposed a real goal-linking defect in addition to test drift/coverage gaps. The fix preserves the deposit value and ledger transactions while correcting goal ownership and opt-in behavior. A later UI rerun exposed that the holding form had no control for this now-explicit opt-in; an ?Also track this as a goal? switch now sends the choice to the API.

## Verification

`npm run test:api` from `tests/`: **477 passed, 7 skipped** (27 files) on the latest run. The initial run had six failures in the recurring-deposit goal tests; all six passed after the controller fix.

A later targeted financial edge-case pass passed 26 tests with 9 skipped. It added regression guards and fixes for transaction currency mismatches, EMI payoff behavior, final EMI amount, month-end schedules, recurring-loan ownership, and budget category ownership. The production build passed after these code changes.

`npm run e2e` from `tests/`: **43 passed, 1 skipped** (44 total) in Chromium. The existing gold calculator test is marked skipped. The responsive phone route sweep reported no horizontal overflow.

The E2E harness uses an ephemeral test backend/database and its own ports; the run did not create or modify production financial data.


## Follow-up financial audit (2026-11-29)

A second targeted pass added or activated regressions for additional high-risk cases and fixed six confirmed defects:

- **Currency integrity (B3):** reject create/edit operations that put a transaction in a currency different from its account; transfers must match both accounts.
- **Recurring EMI payoff (B11):** stop rules once the linked loan is paid or missing, preventing zero-effect repeat debits.
- **Final EMI amount (B13):** cap the last debit at remaining principal plus that period's interest.
- **Month-end schedules (B12):** clamp dates to the target month's last day and calculate every recurrence from the original anchor, preventing schedule drift after February.
- **Loan ownership (B14):** reject recurring rules linked to a loan owned by another user.
- **Budget category ownership (B22):** reject cross-user category links on create and update.
- **Import amount parsing (B7):** parse comma-decimal amounts in semicolon-delimited CSV and reject negative amounts rather than turning them positive.

The edge-case API suite passed 27 tests with 7 documented skips. Its new concurrent run-due/per-rule test confirms one posted occurrence, one account debit, and one history row when those API requests race. The recurring processing paths now share an atomic lease claim; a process crash between ledger writes and schedule advancement remains a separate recovery concern. Import now stages account/category references while validating rows and compensates database write failures; a crash between independent Mongo writes can still leave a partial batch. The import API suite passed 8 tests and its focused Playwright upload suite passed 3 tests. The latest complete API suite passed 478 tests with 7 skips; the production server build passed. The remaining gaps include multi-currency net-worth conversion, crash-atomic imports and duplicate handling, base-currency conversion policy, IOU net-worth treatment, manual category preservation, and TOTP replay prevention.
