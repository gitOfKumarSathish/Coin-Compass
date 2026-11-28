import { RecurringTransaction, type RecurringDoc } from "../models/RecurringTransaction";
import { Transaction } from "../models/Transaction";
import { applyLoanPayment } from "./loanService";
import { applyGoalContribution } from "./goalService";
import { buyFund } from "./fundService";
import { depositToHolding } from "./depositService";
import { Loan } from "../models/Loan";
import { monthlyInterest } from "./loanService";
import { HttpError } from "../middleware/errorHandler";
import { randomUUID } from "node:crypto";
import { notify } from "./notificationService";
import { ruleTitle, postedDedupeKey, endedDedupeKey } from "./notificationLogic";
import { addDays, addMonths, addYears } from "../utils/dateRange";

type RuleDoc = RecurringDoc & { _id: unknown; save: () => Promise<unknown> };

export function advance(date: Date, frequency: string, interval: number, anchor: Date = date): Date {
  switch (frequency) {
    case "daily":
      return addDays(date, interval);
    case "weekly":
      return addDays(date, 7 * interval);
    case "monthly":
      return addMonths(anchor, monthOffset(anchor, date) + interval);
    case "yearly":
      return addYears(anchor, yearOffset(anchor, date) + interval);
    default:
      return addMonths(anchor, monthOffset(anchor, date) + interval);
  }
}

function monthOffset(anchor: Date, date: Date): number {
  return (date.getFullYear() - anchor.getFullYear()) * 12 + date.getMonth() - anchor.getMonth();
}

function yearOffset(anchor: Date, date: Date): number {
  return date.getFullYear() - anchor.getFullYear();
}

const GUARD_MAX = 2000; // safety against runaway loops
const CLAIM_LEASE_MS = 10 * 60 * 1000;

function claimUpdate(now: Date, token: string) {
  return {
    $or: [{ processingToken: null }, { processingUntil: { $lte: now } }],
    update: {
      $set: {
        processingToken: token,
        processingUntil: new Date(now.getTime() + CLAIM_LEASE_MS),
      },
    },
  };
}

async function releaseClaim(id: unknown, token: string): Promise<void> {
  await RecurringTransaction.updateOne(
    { _id: id, processingToken: token },
    { $set: { processingToken: null, processingUntil: null } }
  );
}

/**
 * Roll a schedule forward from `startDate` to the first occurrence that is >= `now`,
 * without emitting anything. Used to re-anchor a rule after its start date changes so
 * an edit can never back-post a burst of catch-up transactions.
 */
export function nextRunFrom(
  startDate: Date,
  frequency: string,
  interval: number,
  now: Date = new Date()
): Date {
  let next = new Date(startDate);
  let iterations = 0;
  while (next < now && iterations < GUARD_MAX) {
    next = advance(next, frequency, interval, startDate);
    iterations += 1;
  }
  return next;
}

/**
 * Compute the next `count` scheduled run dates for a rule from its current nextRun,
 * respecting endDate. Pure — does not touch the database.
 */
export function previewOccurrences(
  rule: { frequency: string; interval: number; nextRun: Date; startDate?: Date; endDate?: Date | null },
  count = 5
): Date[] {
  const out: Date[] = [];
  let next = new Date(rule.nextRun);
  let iterations = 0;
  while (out.length < count && iterations < GUARD_MAX) {
    if (rule.endDate && next > rule.endDate) break;
    out.push(new Date(next));
    next = advance(next, rule.frequency, rule.interval, rule.startDate ?? rule.nextRun);
    iterations += 1;
  }
  return out;
}

/**
 * Post every occurrence of a single rule that is due (<= now), mutating the rule's
 * nextRun/lastRun/active in place. Caller is responsible for saving the rule.
 * Returns the number of transactions created.
 */
async function postDueForRule(rule: RuleDoc, now: Date): Promise<number> {
  let next = new Date(rule.nextRun);
  let created = 0;
  let iterations = 0;

  while (next <= now && iterations < GUARD_MAX) {
    if (rule.endDate && next > rule.endDate) break;

    // A SIP doesn't post an ordinary transaction: it buys units at the day's NAV,
    // and the purchase brings its own ledger leg (bank → Securities). If the buy
    // fails — no NAV published yet, the account gone — stop without advancing, so
    // the installment is retried on the next run rather than silently skipped.
    if (rule.fund) {
      try {
        await buyFund(String(rule.user), {
          schemeCode: rule.fund,
          account: String(rule.account),
          amount: rule.amount,
          buyDate: new Date(next),
          fees: 0,
          folio: rule.fundFolio ?? "",
          note: rule.note ?? "",
          recordCash: true,
          sip: rule._id,
          recurring: rule._id,
        });
      } catch (e) {
        console.error("[recurring] SIP purchase failed for rule", String(rule._id), e);
        break;
      }
      created += 1;
      rule.lastRun = new Date(next);
      next = advance(next, rule.frequency, rule.interval, rule.startDate);
      iterations += 1;
      continue;
    }

    // An RD instalment is the same idea as a SIP: it doesn't post an ordinary
    // transaction, it pays into a deposit — and that deposit brings its own
    // ledger leg (bank → Deposits), so the instalment never lands in a spending
    // chart. Same failure handling: stop without advancing so the instalment is
    // retried rather than silently skipped.
    if (rule.holding) {
      try {
        await depositToHolding(String(rule.user), {
          holding: String(rule.holding),
          account: String(rule.account),
          amount: rule.amount,
          date: new Date(next),
          note: rule.note ?? "",
          recurring: rule._id,
        });
      } catch (e) {
        console.error("[recurring] deposit failed for rule", String(rule._id), e);
        break;
      }
      created += 1;
      rule.lastRun = new Date(next);
      next = advance(next, rule.frequency, rule.interval, rule.startDate);
      iterations += 1;
      continue;
    }

    // An EMI ends with its loan. Do not keep charging the account after the
    // principal is cleared, and cap the final debit at principal plus this
    // period's interest instead of the nominal EMI amount.
    let paymentAmount = rule.amount;
    if (rule.loan) {
      const loan = await Loan.findOne({ _id: rule.loan, user: rule.user });
      if (!loan || loan.status !== "active" || loan.outstanding <= 0) {
        rule.active = false;
        break;
      }
      paymentAmount = Math.min(rule.amount, loan.outstanding + monthlyInterest(loan.outstanding, loan.roi));
    }

    const posted = await Transaction.create({
      user: rule.user,
      type: rule.type,
      amount: paymentAmount,
      account: rule.account,
      toAccount: rule.toAccount,
      category: rule.category,
      date: new Date(next),
      note: rule.note,
      payee: rule.payee,
      tags: rule.tags,
      currency: rule.currency,
      recurring: rule._id,
      loan: rule.loan,
      goal: rule.goal,
    });
    let touched = false;
    if (rule.loan) {
      const { principal, interest } = await applyLoanPayment(rule.loan, rule.user, paymentAmount);
      posted.loanPrincipal = principal;
      posted.loanInterest = interest;
      touched = true;
    }
    if (rule.goal) {
      posted.goalContribution = await applyGoalContribution(rule.goal, rule.user, rule.amount);
      touched = true;
    }
    if (touched) await posted.save();
    created += 1;
    rule.lastRun = new Date(next);
    next = advance(next, rule.frequency, rule.interval, rule.startDate);
    iterations += 1;
    if (rule.loan && posted.loanPrincipal != null) {
      const loan = await Loan.findOne({ _id: rule.loan, user: rule.user }).select("outstanding status").lean();
      if (!loan || loan.status !== "active" || loan.outstanding <= 0) {
        rule.active = false;
        break;
      }
    }
  }

  rule.nextRun = next;
  if (rule.endDate && next > rule.endDate) rule.active = false;
  return created;
}

/**
 * Materialize recurring rules whose nextRun is due (<= now). The hourly cron calls this
 * with no userId (all users, stamping each posted txn with its rule's owner); the
 * user-facing "Run due" button passes a userId to process only that user's rules.
 * Returns the number of transactions created.
 */
export async function processDueRecurring(now: Date = new Date(), userId?: string): Promise<number> {
  const filter: Record<string, unknown> = { active: true, nextRun: { $lte: now } };
  if (userId) filter.user = userId;
  const dueIds = await RecurringTransaction.find(filter).distinct("_id");
  let created = 0;

  for (const id of dueIds) {
    const token = randomUUID();
    const claim = claimUpdate(now, token);
    const rule = await RecurringTransaction.findOneAndUpdate(
      { ...filter, _id: id, $or: claim.$or },
      claim.update,
      { new: true }
    );
    if (!rule) continue; // Another worker claimed or advanced it first.
    const doc = rule as unknown as RuleDoc;
    const wasActive = doc.active;
    try {
      const createdForRule = await postDueForRule(doc, now);
      created += createdForRule;
      await rule.save();
      // Only the automatic (all-users) cron path raises notifications. A user-initiated
      // "Run due" already shows a toast, so it stays notification-free to avoid duplicate
      // feedback for an action they just performed.
      if (!userId) await notifyRulePosted(doc, wasActive, createdForRule);
    } finally {
      await releaseClaim(id, token);
    }
  }

  return created;
}

/** Emit the recurring.posted / recurring.ended notifications after a cron post. */
async function notifyRulePosted(
  rule: RuleDoc,
  wasActive: boolean,
  created: number
): Promise<void> {
  try {
    if (created > 0 && rule.lastRun) {
      await notify({
        user: rule.user,
        type: "recurring.posted",
        params: {
          count: created,
          ruleTitle: ruleTitle(rule),
          amount: rule.amount,
          currency: rule.currency,
          type: rule.type,
        },
        link: "/recurring",
        recurring: rule._id,
        dedupeKey: postedDedupeKey(String(rule._id), new Date(rule.lastRun)),
      });
    }
    if (wasActive && !rule.active) {
      await notify({
        user: rule.user,
        type: "recurring.ended",
        params: { ruleTitle: ruleTitle(rule) },
        link: "/recurring",
        recurring: rule._id,
        dedupeKey: endedDedupeKey(String(rule._id)),
      });
    }
  } catch (e) {
    // A notification failure must never abort the cron's posting work.
    console.error("[notify] recurring post notification failed for rule", String(rule._id), e);
  }
}

/**
 * Post the due occurrences for a single rule owned by the user (per-rule "run now").
 * Returns the number of transactions created, or null if the rule doesn't exist / isn't theirs.
 */
export async function runRule(id: string, userId: string, now: Date = new Date()): Promise<number | null> {
  const token = randomUUID();
  const claim = claimUpdate(now, token);
  const rule = await RecurringTransaction.findOneAndUpdate(
    { _id: id, user: userId, active: true, nextRun: { $lte: now }, $or: claim.$or },
    claim.update,
    { new: true }
  );
  if (!rule) {
    return (await RecurringTransaction.exists({ _id: id, user: userId })) ? 0 : null;
  }
  try {
    const created = await postDueForRule(rule as unknown as RuleDoc, now);
    await rule.save();
    return created;
  } finally {
    await releaseClaim(rule._id, token);
  }
}

/**
 * Post exactly ONE occurrence of a user's rule (optionally overriding amount/date),
 * link it to the rule, then advance nextRun by one interval. Used by the dashboard
 * "Post" confirmation where the user may tweak the amount/date before posting.
 * Returns the updated rule, or null if it doesn't exist / isn't theirs.
 */
export async function postOneOccurrence(
  id: string,
  userId: string,
  opts: { amount?: number; date?: Date } = {}
): Promise<RuleDoc | null> {
  const token = randomUUID();
  const now = new Date();
  const claim = claimUpdate(now, token);
  const rule = await RecurringTransaction.findOneAndUpdate(
    { _id: id, user: userId, active: true, $or: claim.$or },
    claim.update,
    { new: true }
  );
  if (!rule) return null;

  try {
  const date = opts.date ? new Date(opts.date) : new Date(rule.nextRun);
  let amount = opts.amount != null ? opts.amount : rule.amount;

  if (rule.loan) {
    const loan = await Loan.findOne({ _id: rule.loan, user: userId });
    if (!loan || loan.status !== "active" || loan.outstanding <= 0) {
      throw new HttpError(400, "This loan is already paid off", "LOAN_ALREADY_PAID");
    }
    amount = Math.min(amount, loan.outstanding + monthlyInterest(loan.outstanding, loan.roi));
  }

  // An RD rule pays into its deposit here too, exactly as the scheduled run does
  // — otherwise "Post now" would book the instalment as a plain expense and the
  // deposit would quietly fall behind the ledger.
  if (rule.holding) {
    await depositToHolding(String(rule.user), {
      holding: String(rule.holding),
      account: String(rule.account),
      amount,
      date,
      note: rule.note ?? "",
      recurring: rule._id,
    });
    rule.lastRun = date;
    const nextDue = advance(new Date(rule.nextRun), rule.frequency, rule.interval, new Date(rule.startDate));
    rule.nextRun = nextDue;
    if (rule.endDate && nextDue > rule.endDate) rule.active = false;
    await rule.save();
    return rule as unknown as RuleDoc;
  }

  const posted = await Transaction.create({
    user: rule.user,
    type: rule.type,
    amount,
    account: rule.account,
    toAccount: rule.toAccount,
    category: rule.category,
    date,
    note: rule.note,
    payee: rule.payee,
    tags: rule.tags,
    currency: rule.currency,
    recurring: rule._id,
    loan: rule.loan,
    goal: rule.goal,
  });
  let touched = false;
  if (rule.loan) {
    const { principal, interest } = await applyLoanPayment(rule.loan, rule.user, amount);
    posted.loanPrincipal = principal;
    posted.loanInterest = interest;
    touched = true;
  }
  if (rule.goal) {
    posted.goalContribution = await applyGoalContribution(rule.goal, rule.user, amount);
    touched = true;
  }
  if (touched) await posted.save();

  rule.lastRun = date;
  const next = advance(new Date(rule.nextRun), rule.frequency, rule.interval, new Date(rule.startDate));
  rule.nextRun = next;
  if (rule.endDate && next > rule.endDate) rule.active = false;
  if (rule.loan) {
    const loan = await Loan.findOne({ _id: rule.loan, user: rule.user }).select("outstanding status").lean();
    if (!loan || loan.status !== "active" || loan.outstanding <= 0) rule.active = false;
  }
  await rule.save();
  return rule as unknown as RuleDoc;
  } finally {
    await releaseClaim(rule._id, token);
  }
}

/**
 * Skip the next scheduled occurrence of a user's rule without posting a transaction:
 * advance nextRun by one interval (deactivating if that passes endDate).
 * Returns the updated rule, or null if it doesn't exist / isn't theirs.
 */
export async function skipNextOccurrence(id: string, userId: string): Promise<RuleDoc | null> {
  const rule = await RecurringTransaction.findOne({ _id: id, user: userId });
  if (!rule) return null;
  const next = advance(new Date(rule.nextRun), rule.frequency, rule.interval, new Date(rule.startDate));
  rule.nextRun = next;
  if (rule.endDate && next > rule.endDate) rule.active = false;
  await rule.save();
  return rule as unknown as RuleDoc;
}
