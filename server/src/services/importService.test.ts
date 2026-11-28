import { describe, it, expect } from "vitest";
import { normalizeMerchantKey, parseCsv } from "./importService";

describe("importService.parseCsv", () => {
  it("parses a simple comma-separated table", () => {
    const rows = parseCsv("Date,Type,Amount\n2026-01-01,expense,100");
    expect(rows).toEqual([
      ["Date", "Type", "Amount"],
      ["2026-01-01", "expense", "100"],
    ]);
  });

  it("handles quoted fields containing commas", () => {
    const rows = parseCsv('Note,Amount\n"Lunch, with tax",250');
    expect(rows[1]).toEqual(["Lunch, with tax", "250"]);
  });

  it("unescapes doubled quotes inside a quoted field", () => {
    const rows = parseCsv('Note\n"She said ""hi"""');
    expect(rows[1]).toEqual(['She said "hi"']);
  });

  it("supports newlines embedded in quoted fields", () => {
    const rows = parseCsv('Note,Amount\n"line1\nline2",10');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(["line1\nline2", "10"]);
  });

  it("tolerates CRLF line endings and a leading BOM", () => {
    const rows = parseCsv("﻿a,b\r\n1,2\r\n");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("auto-detects a semicolon delimiter", () => {
    const rows = parseCsv("Date;Type;Amount\n2026-01-01;income;500");
    expect(rows[1]).toEqual(["2026-01-01", "income", "500"]);
  });

  it("drops fully blank lines", () => {
    const rows = parseCsv("a,b\n\n1,2\n\n");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("flushes a final row without a trailing newline", () => {
    const rows = parseCsv("a,b\n1,2");
    expect(rows[1]).toEqual(["1", "2"]);
  });
});

describe("importService.normalizeMerchantKey", () => {
  it("keeps the readable UPI merchant and drops handles, references, and channel tails", () => {
    expect(normalizeMerchantKey("UPI-ZOMATO LTD-***********.RZP@HDFCBANK-HDFC0MERUPI-387245254-PAY VIA RAZORPAY", ""))
      .toBe("ZOMATO LTD");
  });

  it("keeps person counterparties distinct for review", () => {
    expect(normalizeMerchantKey("UPI-RAHUL KUMAR-******@OKSBI-SBIN0001-998877-PAYMENT FROM PHONE", ""))
      .toBe("RAHUL KUMAR");
  });

  it("extracts the counterparty after IDFC UPI and reference segments", () => {
    expect(normalizeMerchantKey("UPI/DR/630590424352/GDM HOSP/YESB/Q284406/Payment from PhonePe", ""))
      .toBe("GDM HOSP");
    expect(normalizeMerchantKey("UPI/CR/501480675960/SUBHA/KKBK/7339054/Payment from PhonePe", ""))
      .toBe("SUBHA");
  });

  it("extracts IMPS and NEFT counterparties after the bank reference", () => {
    expect(normalizeMerchantKey("IMPS-OPM/630618212279/BLOOMSKILL TECH/SBIN0012781/7834/", ""))
      .toBe("BLOOMSKILL TECH");
    expect(normalizeMerchantKey("NEFT/IDFB6315M7218829/BLOOMSKILL TECH/SBIN0012781", ""))
      .toBe("BLOOMSKILL TECH");
  });

  it("groups cash withdrawals and known Capfloat mandates by payment type", () => {
    expect(normalizeMerchantKey("ATW-416021XXXXXX0754-S1ACTN59-SALEM", "")).toBe("ATM CASH WITHDRAWAL");
    expect(normalizeMerchantKey("ACH D- TP EMANDATE CAPFLOAT-12345678", "")).toBe("ACH D-TP EMANDATE CAPFLOAT");
  });
});
