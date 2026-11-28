# CoinCompass — Bug / Gap Audit

A code-level audit of the financial API, cross-checked with an automated repro suite (`tests/src/api/edge-cases.spec.ts`). Confirmed defects have regression tests; fixes are ordinary passing assertions. Documented gaps are retained as visible skips when they need a product decision or a heavier harness (CSV upload / FX / concurrency).

**Confirmed defects in the edge-case suite: 17 fixed and guarded; no open confirmed defects in this suite. Seven documented gaps still need a policy decision or heavier harness.**

Legend: bug = wrong result or data corruption; gap = missing safeguard; improvement = lower-severity issue.
FIXED = guarded by a passing regression test; OPEN = confirmed and still unresolved.

---

## Confirmed — reproduced by a test

| ID | Status | Sev | Where | The defect (and what *should* happen) |
|----|--------|-----|-------|----------------------------------------|
| **B1** | ✅ | 🔴 high | `controllers/transactionController.ts` | The same-account / no-destination transfer guards existed **only on create**. You could `PATCH` a normal expense into a transfer with `toAccount == account` (or no `toAccount`) — money left as `transferOut` with no matching `transferIn`. **Fixed:** `updateTransaction` now validates the effective transfer after the merge. |
| **B2** | ✅ | 🔴 high | `controllers/accountController.ts` | Force-deleting an account ran `Transaction.deleteMany`, **bypassing** loan-reversal + credit-cascade → loans kept a wrongly-reduced `outstanding`, credits dangled. **Fixed:** force-delete now reverses each txn's loan payment and cascades its credit before removal. |
| **B3** | ? | ?? high | `controllers/transactionController.ts` | Create/edit reject currency mismatches; transfers require source, destination, and transaction currencies to agree. |
| **B4** | ✅ | 🔴 high | `controllers/reportController.ts`, `exportController.ts` | Reports/export used `date < midnight-of-"to"`, **dropping every transaction on the last day** of the range. **Fixed:** `to` is now inclusive (end = start of next day). |
| **B11** | ? | ?? high | `services/recurringService.ts` | Due EMI processing deactivates rules after payoff and prevents extra charges. |
| **B12** | ? | ?? med | `utils/dateRange.ts` | Month addition clamps impossible dates and preserves end-of-month schedules. |
| **B13** | ? | ?? med | `services/recurringService.ts` | Final recurring loan payment is capped at remaining principal plus period interest. |
| **B14** | ? | ?? med | `controllers/recurringController.ts` | Recurring rule create/update reject loans not owned by the caller. |
| **B16** | ✅ | 🟠 med | `controllers/loanController.ts` | `deleteLoan` didn't cascade: past transactions kept a **dangling `loan` id** and linked recurring rules stayed active. **Fixed:** delete now unlinks transactions and detaches recurring rules. |
| **B17** | ✅ | 🟠 med | `validators/schemas.ts` `loanSchema` | A **non-amortizing loan** (`emi ≤ monthly interest`) and `startDate > endDate` were accepted. **Fixed:** two refines reject both. |
| **B18** | ✅ | 🔴 med | `validators/schemas.ts` `recurringSchema` | Recurring transfers had **no transfer refine** → same-account / destination-less recurring transfers vanished money each run. **Fixed:** mirrors the one-off transfer refines. |
| **B19** | ✅ | 🔴 high | `controllers/categoryController.ts` | Deleting a budget's category made `categoryIdOf(null)` drop the filter → the budget **silently counted every expense**. **Fixed:** deleting a category now removes its scoped budgets. |
| **B22** | ? | ?? med | `controllers/budgetController.ts` | Budget create/update reject categories not owned by the caller. |
| **B23** | ✅ | 🔴 low | `controllers/goalController.ts` | `updateGoal` used a raw `findOneAndUpdate` and **never recomputed `achievedAt`**. **Fixed:** it now recomputes achievement like `contributeGoal`. |
| **B24** | ✅ | 🟠 low | `services/creditService.ts` | `updateCredit` merged `account` with `patch.account ?? old`, so `account: null` couldn't **clear** the account. **Fixed:** distinguishes "absent" from "explicit null". |

> B3, B7, B11, B12, B13, B14, and B22 are fixed; their assertions now run as normal regression tests.
> B15 is fixed for concurrent cron / global run-due / per-rule run requests using an atomic lease claim, with a competing API-request regression test. A process crash between the ledger write and schedule advancement remains a separate crash-recovery concern.

---

## Documented — verified, but need a decision / heavier harness

| ID | Sev | Where | The gap |
|----|-----|-------|---------|
| **B5** | 🔴 high | `balanceService.ts:85`, `networthService.ts:42` | **Net worth sums balances across currencies as one unit** (`rateToBase` is stored but never applied). ₹100k + $1k reads as 101,000. Needs an FX policy. |
| **B6** | 🟠 high | `services/importService.ts` | Invalid rows no longer persist their staged accounts/categories, and database write errors trigger compensating cleanup. A process crash between the separate Mongo writes can still leave a partial import; true crash-atomic imports need a transaction-capable Mongo deployment or a staged commit design. |
| **B7** | ? | ?? med | `services/importService.ts` | Import parses comma-decimal and thousands formats and rejects negative amounts instead of silently flipping their sign. |
| **B8** | 🔴 high | `controllers/settingsController.ts:28` | Changing `baseCurrency` **only relabels** — stored amounts are never converted, and the CSV export filename claims the new currency while cells hold the old numbers. |
| **B9** | 🟠 med | `services/importService.ts:229` | **No duplicate detection** — re-importing the same file (or an export→import round-trip) silently doubles every transaction. |
| **B10** | 🔵 med | `services/networthService.ts:47` | Net worth ignores **outstanding credits (IOUs)** entirely; only reflected credits (via their account txn) move the needle. |
| **B21** | 🟠 med | `controllers/budgetController.ts:32` | Budget periods ignore the user's **`firstDayOfWeek` / `monthStartDay`** settings (and `budget.startDate`) — a salary-cycle or Sunday-week user sees spend in the wrong window at boundaries. |
| **B25** | 🔵 low | `services/creditService.ts:123` | Editing a reflected credit **overwrites** the linked transaction's category back to the credit category, discarding a user's manual re-categorization. |
| **B26** | 🟠 low | `services/twoFactorService.ts:201` | A **TOTP code is replayable** within its ~30s window (no used-token tracking). Email + backup codes are correctly single-use; TOTP isn't. |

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
