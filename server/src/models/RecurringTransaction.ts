import { Schema, model, type InferSchemaType } from "mongoose";

export const RECURRENCE_FREQUENCIES = ["daily", "weekly", "monthly", "yearly"] as const;

const recurringSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    // transaction template
    type: { type: String, enum: ["income", "expense", "transfer"], required: true },
    amount: { type: Number, required: true, min: 0 },
    account: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    toAccount: { type: Schema.Types.ObjectId, ref: "Account", default: null },
    category: { type: Schema.Types.ObjectId, ref: "Category", default: null },
    note: { type: String, default: "" },
    payee: { type: String, default: "" },
    tags: { type: [String], default: [] },
    currency: { type: String, default: "INR" },
    // When set, each posted occurrence reduces this loan's outstanding (e.g. an EMI).
    loan: { type: Schema.Types.ObjectId, ref: "Loan", default: null },
    // When set, each posted occurrence adds its amount to this savings goal's progress
    // (e.g. a monthly auto-debit that also counts toward a "Car Insurance" goal).
    goal: { type: Schema.Types.ObjectId, ref: "Goal", default: null },
    // A SIP: each posted occurrence buys `amount` worth of this scheme at the
    // NAV of the day, instead of posting an ordinary transaction. Holds AMFI's
    // scheme code rather than a Fund ref — the scheme is what the AMC debits.
    fund: { type: String, default: null, trim: true },
    /** The folio the SIP's units are allotted into. A label, as on the lot. */
    fundFolio: { type: String, default: "", trim: true },
    // An RD instalment (or any standing order into a deposit): each posted
    // occurrence pays `amount` into this holding instead of posting an ordinary
    // transaction. The deposit brings its own ledger leg (bank → Deposits), so the
    // money leaves the account without ever being counted as spending.
    holding: { type: Schema.Types.ObjectId, ref: "Holding", default: null },
    // recurrence rule
    frequency: { type: String, enum: RECURRENCE_FREQUENCIES, default: "monthly" },
    interval: { type: Number, default: 1, min: 1 }, // every N frequency units
    startDate: { type: Date, required: true, default: Date.now },
    nextRun: { type: Date, required: true, default: Date.now },
    endDate: { type: Date, default: null },
    lastRun: { type: Date, default: null },
    active: { type: Boolean, default: true },
    // Atomic lease so a cron worker and a manual "Run due" request cannot both
    // post the same due occurrence. Expired leases can be reclaimed after a crash.
    processingToken: { type: String, default: null },
    processingUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

export type RecurringDoc = InferSchemaType<typeof recurringSchema>;
export const RecurringTransaction = model("RecurringTransaction", recurringSchema);
