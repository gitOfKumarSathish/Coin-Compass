import { describe, it, expect, inject } from "vitest";
import { MongoClient } from "mongodb";
import { createVerifiedUser, type TestUser } from "../harness/users";

const csvHeaders = { headers: { "Content-Type": "text/csv" } };

async function seedTwoTxns(u: TestUser) {
  const acc = (await u.session.http.post("/accounts", { name: "Wallet" })).data;
  await u.session.http.post("/transactions", { type: "expense", amount: 100, account: acc._id, note: "Lunch" });
  await u.session.http.post("/transactions", { type: "income", amount: 200, account: acc._id });
}

describe("Export — CSV", () => {
  it("exports the user's transactions as CSV", async () => {
    const u = await createVerifiedUser();
    await seedTwoTxns(u);

    const res = await u.session.http.get("/export/csv");
    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toMatch(/text\/csv/);

    const lines = String(res.data).trim().split("\n");
    expect(lines[0]).toMatch(/^Date,Type,Amount/);
    expect(lines.length).toBe(3); // header + 2 rows
    expect(res.data).toContain("100");
    expect(res.data).toContain("200");
  });
});

describe("Import — CSV", () => {
  it("imports transactions, creating missing accounts", async () => {
    const u = await createVerifiedUser();
    const csv = [
      "Date,Type,Amount,Account,Category,Note",
      "2026-01-15,expense,100,Wallet,Food,Lunch",
      "2026-01-16,income,200,Wallet,Salary,Payday",
    ].join("\n");

    const res = await u.session.http.post("/import", csv, csvHeaders);
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ total: 2, imported: 2 });
    expect(res.data.createdAccounts).toContain("Wallet");
    expect((await u.session.http.get("/transactions")).data.total).toBe(2);
  });

  it("rolls back the whole import when a ledger write fails after staging new references", async () => {
    const u = await createVerifiedUser();
    const client = new MongoClient(inject("mongoUri"));
    const db = client.db();
    const marker = "IMPORT_ATOMICITY_TEST_REJECT";
    await client.connect();
    try {
      await db.command({
        collMod: "transactions",
        validator: { note: { $ne: marker } },
        validationLevel: "strict",
        validationAction: "error",
      });
      const csv = [
        "Date,Type,Amount,Account,Category,Note",
        `2026-01-15,expense,100,Atomic Test Wallet,Atomic Test Category,${marker}`,
      ].join("\n");
      const res = await u.session.http.post("/import", csv, csvHeaders);
      expect(res.status).not.toBe(200);
      expect((await u.session.http.get("/transactions")).data.total).toBe(0);
      expect((await u.session.http.get("/accounts")).data.some((a: any) => a.name === "Atomic Test Wallet")).toBe(false);
      expect((await u.session.http.get("/categories")).data.some((c: any) => c.name === "Atomic Test Category")).toBe(false);
      expect((await u.session.http.get("/import/batches")).data).toHaveLength(0);
    } finally {
      await db.command({ collMod: "transactions", validator: {}, validationLevel: "off" });
      await client.close();
    }
  });

  it("reports invalid rows without failing the whole import", async () => {
    const u = await createVerifiedUser();
    const csv = ["Date,Type,Amount,Account", "2026-01-15,expense,100,Wallet", "not-a-date,expense,50,Wallet"].join("\n");
    const res = await u.session.http.post("/import", csv, csvHeaders);
    expect(res.status).toBe(200);
    expect(res.data.imported).toBe(1);
    expect(res.data.failed.length).toBe(1);
  });

  it("does not create accounts resolved only by a rejected row", async () => {
    const u = await createVerifiedUser();
    const csv = [
      "Date,Type,Amount,Account,To Account,Category",
      "2026-01-15,transfer,100,Staged Wallet,staged wallet,",
    ].join("\n");
    const res = await u.session.http.post("/import", csv, csvHeaders);
    expect(res.status).toBe(200);
    expect(res.data.imported).toBe(0);
    expect(res.data.failed).toHaveLength(1);
    expect((await u.session.http.get("/accounts")).data.some((a: any) => /staged wallet/i.test(a.name))).toBe(false);
    expect((await u.session.http.get("/categories")).data.some((c: any) => c.name === "Food")).toBe(false);
  });

  it("refuses to import the same statement twice without duplicating ledger rows", async () => {
    const u = await createVerifiedUser();
    const csv = [
      "Date,Type,Amount,Account,Category,Note",
      "2026-01-15,expense,125,Wallet,Food,Statement transaction",
    ].join("\n");
    const first = await u.session.http.post("/import", csv, csvHeaders);
    const repeated = await u.session.http.post("/import", csv, csvHeaders);
    expect(first.status).toBe(200);
    expect(repeated.status).toBe(409);
    expect(repeated.data.code).toBe("IMPORT_ALREADY_IMPORTED");
    expect((await u.session.http.get("/transactions")).data.total).toBe(1);
    const account = (await u.session.http.get("/accounts")).data.find((a: any) => a.name === "Wallet");
    expect(account.balance).toBe(-125);
  });

  it("parses semicolon CSV decimal commas and rejects negative amounts instead of flipping them", async () => {
    const u = await createVerifiedUser();
    const csv = [
      "Date;Type;Amount;Account;Category;Note",
      "2026-01-15;expense;1.234,56;Wallet;Food;European decimal",
      "2026-01-16;income;-50;Wallet;Salary;Negative must not become positive",
    ].join("\n");
    const res = await u.session.http.post("/import", csv, csvHeaders);
    expect(res.status).toBe(200);
    expect(res.data.imported).toBe(1);
    expect(res.data.failed).toHaveLength(1);
    const txns = (await u.session.http.get("/transactions")).data.items;
    expect(txns).toHaveLength(1);
    expect(txns[0].amount).toBe(1234.56);
    expect(txns[0].type).toBe("expense");
    const account = (await u.session.http.get("/accounts")).data.find((a: any) => a.name === "Wallet");
    expect(account.balance).toBe(-1234.56);
  });

  it("rejects a file missing required columns (400)", async () => {
    const u = await createVerifiedUser();
    const res = await u.session.http.post("/import", "Date,Amount\n2026-01-15,100", csvHeaders);
    expect(res.status).toBe(400);
  });

  it("rejects an empty body (400)", async () => {
    const u = await createVerifiedUser();
    const res = await u.session.http.post("/import", "", csvHeaders);
    expect(res.status).toBe(400);
  });
});

describe("Export → Import round-trip", () => {
  it("transactions exported by one user import cleanly into another", async () => {
    const a = await createVerifiedUser();
    await seedTwoTxns(a);
    const csv = String((await a.session.http.get("/export/csv")).data);

    const b = await createVerifiedUser();
    const res = await b.session.http.post("/import", csv, csvHeaders);
    expect(res.status).toBe(200);
    expect(res.data.imported).toBe(2);
    const batches = (await b.session.http.get("/import/batches")).data;
    expect(batches).toHaveLength(1);
    expect(batches[0].status).toBe("complete");
    expect((await b.session.http.get("/transactions")).data.total).toBe(2);
  });
});
