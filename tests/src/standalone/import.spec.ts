import { describe, expect, it } from "vitest";
import { createVerifiedUser } from "../harness/users";

describe("statement imports on standalone MongoDB", () => {
  it("fails closed without creating any ledger or reference records", async () => {
    const user = await createVerifiedUser();
    const csv = [
      "Date,Type,Amount,Account,Category,Note",
      "2026-01-15,expense,100,Standalone Atomic Wallet,Standalone Atomic Category,No partial writes",
    ].join("\n");
    const res = await user.session.http.post("/import", csv, {
      headers: { "Content-Type": "text/csv" },
    });

    expect(res.status).toBe(503);
    expect(res.data.code).toBe("IMPORT_REQUIRES_REPLICA_SET");
    expect((await user.session.http.get("/transactions")).data.total).toBe(0);
    expect((await user.session.http.get("/accounts")).data.some((a: any) => a.name === "Standalone Atomic Wallet")).toBe(false);
    expect((await user.session.http.get("/categories")).data.some((c: any) => c.name === "Standalone Atomic Category")).toBe(false);
    expect((await user.session.http.get("/import/batches")).data).toHaveLength(0);
  });
});
