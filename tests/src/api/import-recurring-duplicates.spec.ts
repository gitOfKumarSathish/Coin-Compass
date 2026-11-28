import { describe, it, expect } from "vitest";
import { createVerifiedUser } from "../harness/users";

describe("statement import recurring-duplicate review", () => {
  it("omits a matching posted recurring transaction but keeps a same-day manual transaction", async () => {
    const user = await createVerifiedUser();
    const account = (await user.session.http.post("/accounts", { name: "Statement account" })).data;
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    const dateIso = date.toISOString();
    const dateText = dateIso.slice(0, 10);

    const recurring = (await user.session.http.post("/recurring", {
      type: "expense",
      amount: 123.45,
      account: account._id,
      frequency: "monthly",
      startDate: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      note: "Recurring test expense",
    })).data;
    const posted = await user.session.http.post(`/recurring/${recurring._id}/post-one`, { date: dateIso });
    expect(posted.status).toBe(200);

    await user.session.http.post("/transactions", {
      type: "expense",
      amount: 77.77,
      account: account._id,
      date: dateIso,
      note: "Manual same-day transaction",
    });

    const csv = [
      "Date,Type,Amount,Currency,Account,To Account,Category,Payee,Note,Tags",
      `${dateText},expense,123.45,INR,Statement account,,,,Recurring test expense,`,
      `${dateText},expense,77.77,INR,Statement account,,,,Manual same-day transaction,`,
      `${dateText},expense,50.00,INR,Statement account,,,,New transaction,`,
    ].join("\n");
    const preview = await user.session.http.post("/import/preview", Buffer.from(csv), {
      headers: {
        "Content-Type": "text/csv",
        "X-Upload-Filename": "recurring-duplicate-check.csv",
        "X-Client-Timezone": "UTC",
      },
    });

    expect(preview.status).toBe(200);
    expect(preview.data.sourceTotal).toBe(3);
    expect(preview.data.rows).toHaveLength(2);
    expect(preview.data.rows.map((row: { amount: number }) => row.amount)).toEqual([77.77, 50]);
    expect(preview.data.recurringDuplicates).toMatchObject([
      { date: dateText, amount: 123.45, type: "expense", note: "Recurring test expense" },
    ]);
  });
});
