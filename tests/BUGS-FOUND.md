# CoinCompass — Bug / Gap Audit

A code-level audit of the financial API, cross-checked with API and browser regression suites. Confirmed defects have regression tests; fixes are ordinary passing assertions.

**The edge-case suite guards confirmed fixes, including cross-currency net worth, duplicate imports, and TOTP replay. Imports require transaction support and fail closed on standalone MongoDB, preventing partial ledger writes.**

Legend: bug = wrong result or data corruption; gap = missing safeguard; improvement = lower-severity issue.
FIXED = guarded by a passing regression test; OPEN = confirmed and still unresolved.

---

## Confirmed — reproduced by a test

| ID | Status | Sev | Where | The defect (and what *should* happen) |
|----|--------|-----|-------|----------------------------------------|
| **B1** | ✅ | 🔴 high | `controllers/transactionController.ts` | The same-account / no-destination transfer guards existed **only on create**. You could `PATCH` a normal expense into a transfer with `toAccount == account` (or no `toAccount`) — money left as `transferOut` with no matching `transferIn`. **Fixed:** `updateTransaction` now validates the effective transfer after the merge. |
| **B2** | ✅ | 🔴 high | `controllers/accountController.ts` | Force-deleting an account ran `Transaction.deleteMany`, **bypassing** loan-reversal + credit-cascade → loans kept a wrongly-reduced `outstanding`, credits dangled. **Fixed:** force-delete now reverses each txn's loan payment and cascades its credit before removal. |
| **B3** | ✅ | 🔴 high | `controllers/transactionController.ts` | Create/edit reject currency mismatches; transfers require source, destination, and transaction currencies to agree. |
| **B4** | ✅ | 🔴 high | `controllers/reportController.ts`, `exportController.ts` | Reports/export used `date < midnight-of-"to"`, **dropping every transaction on the last day** of the range. **Fixed:** `to` is now inclusive (end = start of next day). |
| **B6** | ✅ | 🔴 high | `services/importService.ts`, `docker-compose.yml` | Imports could leave partial records after a process crash on standalone Mongo. **Fixed:** imports commit in a MongoDB transaction; unsupported standalone servers return `IMPORT_REQUIRES_REPLICA_SET` without writing the batch. The bundled MongoDB now runs as a single-node replica set. |
| **B7** | ✅ | 🟠 med | `services/importService.ts` | CSV amount parsing accepts comma-decimal and thousands formats and rejects negative amounts instead of silently flipping them. |
| **B9** | ✅ | 🟠 med | `services/importService.ts`, `models/ImportBatch.ts` | Re-importing the same transaction rows could duplicate ledger entries. **Fixed:** imports hash the transaction-bearing rows (excluding review-editable category); a unique per-user batch key rejects repeats, including concurrent uploads. |
| **B11** | ✅ | 🔴 high | `services/recurringService.ts` | Due EMI processing deactivates rules after payoff and prevents extra charges. |
| **B12** | ✅ | 🟠 med | `utils/dateRange.ts` | Month addition clamps impossible dates and preserves end-of-month schedules. |
| **B13** | ✅ | 🟠 med | `services/recurringService.ts` | Final recurring loan payment is capped at remaining principal plus period interest. |
| **B14** | ✅ | 🟠 med | `controllers/recurringController.ts` | Recurring rule create/update reject loans not owned by the caller. |
| **B16** | ✅ | 🟠 med | `controllers/loanController.ts` | `deleteLoan` didn't cascade: past transactions kept a **dangling `loan` id** and linked recurring rules stayed active. **Fixed:** delete now unlinks transactions and detaches recurring rules. |
| **B17** | ✅ | 🟠 med | `validators/schemas.ts` `loanSchema` | A **non-amortizing loan** (`emi ≤ monthly interest`) and `startDate > endDate` were accepted. **Fixed:** two refines reject both. |
| **B18** | ✅ | 🔴 med | `validators/schemas.ts` `recurringSchema` | Recurring transfers had **no transfer refine** → same-account / destination-less recurring transfers vanished money each run. **Fixed:** mirrors the one-off transfer refines. |
| **B19** | ✅ | 🔴 high | `controllers/categoryController.ts` | Deleting a budget's category made `categoryIdOf(null)` drop the filter → the budget **silently counted every expense**. **Fixed:** deleting a category now removes its scoped budgets. |
| **B22** | ✅ | 🟠 med | `controllers/budgetController.ts` | Budget create/update reject categories not owned by the caller. |
| **B23** | ✅ | 🔴 low | `controllers/goalController.ts` | `updateGoal` used a raw `findOneAndUpdate` and **never recomputed `achievedAt`**. **Fixed:** it now recomputes achievement like `contributeGoal`. |
| **B24** | ✅ | 🟠 low | `services/creditService.ts` | `updateCredit` merged `account` with `patch.account ?? old`, so `account: null` couldn't **clear** the account. **Fixed:** distinguishes "absent" from "explicit null". |
| **B26** | ✅ | 🟠 low | `services/twoFactorService.ts`, `models/User.ts` | TOTP codes could be replayed within their validity window. **Fixed:** verification atomically records the matched time step, including enrollment confirmation, and rejects that step on reuse. |

> B3, B7, B9, B11, B12, B13, B14, B22, and B26 are fixed; regression tests cover their behavior.
> B15 is fixed for concurrent cron / global run-due / per-rule run requests using an atomic lease claim, with a competing API-request regression test. A process crash between the ledger write and schedule advancement remains a separate crash-recovery concern.

---

### Clarified / retired findings

- **B5:** Fixed using manually maintained rates in Settings. Base currency changes normalize all rates; net worth converts accounts, holdings, liabilities, stocks, funds, and snapshots into the selected base. Stored transaction amounts remain unchanged.
- **B6:** Unsupported standalone MongoDB connections fail closed with a clear 503 response; no partial import is attempted. The Docker setup and test harness use replica sets so normal imports remain available and atomic.
- **B10:** IOUs appear in a separate Dashboard credits card with explicit text that they are excluded from core net worth.

- **B8:** Base-currency selection does not rewrite stored transaction amounts. Manually configured rates convert current asset and liability values for net-worth reporting; users maintain those rates in Settings.
- **B21:** `firstDayOfWeek` / `monthStartDay` settings no longer exist in the model or UI, so this is not a current behavior bug.
- **B25:** Editing a linked transaction deliberately detaches its reflection before saving a manual category; later credit edits do not rebuild or overwrite that standalone transaction.

---

## Invariants that hold (green regression guards)

These already behave correctly and are now locked in:

- A transfer **conserves total money** across both accounts.
- Create + delete of a transaction is a **perfect balance no-op**.
- Deleting a **reflected credit** also deletes its linked transaction (the cascade fix).
- A loan part-payment **never drives `outstanding` negative** and closes at 0.
- **Ownership isolation** — a stranger can't modify another user's loan (404).
- Running a due rule **twice in a row posts each occurrence once** (sequential idempotency).

---

### How to run

```bash
cd tests
npx vitest run src/api/edge-cases.spec.ts     # this suite
npx vitest run                                # everything
npx vite preview --outDir reports/api         # open the HTML report
```
