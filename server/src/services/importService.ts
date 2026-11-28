import mongoose, { Types, type ClientSession } from "mongoose";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import * as XLS from "xlsx";
import pdfjs from "pdfjs-dist/legacy/build/pdf.js";
import { Account } from "../models/Account";
import { Category } from "../models/Category";
import { Transaction } from "../models/Transaction";
import { ImportBatch } from "../models/ImportBatch";
import { ImportCategoryRule } from "../models/ImportCategoryRule";
import { HttpError } from "../middleware/errorHandler";

export interface ImportResult {
  batchId: string | null;
  total: number;
  imported: number;
  failed: { row: number; error: string }[];
  createdCategories: string[];
  createdAccounts: string[];
  learnedRules: number;
  recurringDuplicates: ImportRecurringDuplicate[];
}

export interface ImportRecurringDuplicate {
  row: number;
  date: string;
  time: string | null;
  amount: number;
  type: "income" | "expense" | "transfer";
  currency: string;
  note: string;
}

export interface ImportPreviewRow {
  row: number;
  date: string;
  time: string | null;
  type: "income" | "expense" | "transfer";
  amount: number;
  currency: string;
  account: string;
  toAccount: string;
  category: string;
  payee: string;
  note: string;
  tags: string[];
  suggestedCategory: string;
  groupKey: string;
  merchantKey: string;
  bank: string;
  categorySource: "file" | "remembered" | "suggested" | "none";
}

export interface ImportPreview {
  fileName: string;
  total: number;
  sourceTotal: number;
  sourceAmountTotal: number;
  convertedAmountTotal: number;
  recurringDuplicateAmountTotal: number;
  bank: string | null;
  rows: ImportPreviewRow[];
  failed: { row: number; error: string }[];
  recurringDuplicates: ImportRecurringDuplicate[];
}

/**
 * Parse CSV text into a matrix of string cells. Handles quoted fields, escaped
 * quotes (""), embedded commas/newlines, CRLF line endings, a leading BOM, and
 * auto-detects a ';' delimiter (common in Excel exports from some locales).
 */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, ""); // strip UTF-8 BOM
  const nl = text.indexOf("\n");
  const firstLine = nl === -1 ? text : text.slice(0, nl);
  const delimiter = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (c !== "\r") {
      field += c;
    }
  }
  // flush trailing field/row (files may not end in a newline)
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // drop blank lines
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

// Header labels (lowercased) -> canonical field. Matches the export columns plus common aliases.
const HEADER_ALIASES: Record<string, string> = {
  date: "date",
  type: "type",
  amount: "amount",
  currency: "currency",
  account: "account",
  "account from": "account",
  "from account": "account",
  "to account": "toAccount",
  "toaccount": "toAccount",
  "to_account": "toAccount",
  category: "category",
  payee: "payee",
  note: "note",
  notes: "note",
  description: "note",
  tags: "tags",
  bank: "bank",
  narration: "note",
  remarks: "note",
  "transaction details": "note",
  "transaction description": "note",
  particulars: "note",
  "withdrawal amt.": "withdrawal",
  "withdrawal amt": "withdrawal",
  "debit amount": "withdrawal",
  debit: "withdrawal",
  "deposit amt.": "deposit",
  "deposit amt": "deposit",
  "credit amount": "deposit",
  credit: "deposit",
};

const REQUIRED = ["date", "type", "amount"] as const;

// Palette for auto-created categories so they're visually distinct.
const CATEGORY_COLORS = [
  "#2563EB", "#16A34A", "#DC2626", "#D97706", "#7C3AED",
  "#0891B2", "#DB2777", "#65A30D", "#EA580C", "#4F46E5",
];

function parseAmount(raw: string): number {
  const value = raw.trim();
  if (!value) return NaN;
  const parenthesizedNegative = /^\(.*\)$/.test(value);
  let cleaned = value.replace(/[^0-9,.-]/g, "");
  const negative = parenthesizedNegative || cleaned.startsWith("-");
  cleaned = cleaned.replace(/-/g, "");
  const comma = cleaned.lastIndexOf(",");
  const dot = cleaned.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    // The last separator is the decimal mark; the other is grouping.
    const decimal = Math.max(comma, dot);
    const integer = cleaned.slice(0, decimal).replace(/[,.]/g, "");
    const fraction = cleaned.slice(decimal + 1).replace(/[,.]/g, "");
    cleaned = `${integer}.${fraction}`;
  } else if (comma >= 0) {
    // A three-digit tail is a thousands group (1,234); otherwise treat comma
    // as a decimal mark (1234,56), common in semicolon-delimited CSV exports.
    const groups = cleaned.split(",");
    const groupedThousands = /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((g) => /^\d{3}$/.test(g));
    cleaned = groupedThousands ? groups.join("") : `${groups.slice(0, -1).join("")}.${groups.at(-1)}`;
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return NaN;
  return negative ? -n : n;
}

function parseDate(raw: string): Date | null {
  const t = raw.trim();
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseImportDate(raw: string, bankStatement: boolean): Date | null {
  const text = raw.trim();
  if (bankStatement) {
    const dmy = text.match(/^(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})$/);
    if (dmy) {
      const year = dmy[3].length === 2 ? `${Number(dmy[3]) < 70 ? "20" : "19"}${dmy[3]}` : dmy[3];
      return parseDate(`${year}-${dmy[2]}-${dmy[1]}`);
    }
  }
  return parseDate(text);
}

function importDateKey(raw: string, parsed: Date, bankStatement: boolean, timeZone: string): string {
  const text = raw.trim();
  const isoDate = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (isoDate && !text.includes("T")) return isoDate[1];
  const dmy = bankStatement ? text.match(/^(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})$/) : null;
  if (dmy) return `${dmy[3].length === 2 ? `${Number(dmy[3]) < 70 ? "20" : "19"}${dmy[3]}` : dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return calendarDateKey(parsed, timeZone);
}

function calendarDateKey(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function importTime(raw: string, date: Date, timeZone: string): string | null {
  if (!/(?:T|\s)\d{1,2}:\d{2}/.test(raw)) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}

/** Stringify an ExcelJS cell value into the plain text our row mapper expects. */
function cellToString(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.slice(11, 23) === "00:00:00.000" ? iso.slice(0, 10) : iso;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) {
      return (o.richText as { text?: string }[]).map((r) => r.text ?? "").join("");
    }
    if ("result" in o) return cellToString(o.result); // formula â†’ its computed value
    if ("text" in o) return cellToString(o.text); // hyperlink
    if ("error" in o) return "";
    return "";
  }
  return String(v);
}

/** Read the first worksheet of an .xlsx workbook into a matrix of string cells. */
export async function xlsxToRows(buffer: Buffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  // Cast sidesteps @types/node's generic Buffer vs exceljs's Buffer typing; exceljs
  // accepts a Node Buffer at runtime.
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.worksheets.find((sheet) => {
    const headers: string[] = [];
    sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, column) => { headers[column - 1] = cellToString(cell.value).trim().toLowerCase(); });
    return BANK_ADAPTERS.some((adapter) => adapter.matches(headers));
  }) ?? wb.worksheets[0];
  if (!ws) return [];
  const colCount = ws.columnCount;
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let c = 1; c <= colCount; c += 1) cells.push(cellToString(row.getCell(c).value).trim());
    rows.push(cells);
  });
  return rows.filter((r) => r.some((cell) => cell !== ""));
}

/**
 * Import transactions from CSV text. Resolves accounts and categories by name,
 * creating any that don't exist (categories keyed by name + type). Invalid rows
 * are collected in `failed` and skipped; valid rows are inserted.
 */
export async function importTransactionsCsv(
  text: string,
  userId: string,
  defaultCurrency = "INR",
  fileName = "transactions.csv"
): Promise<ImportResult> {
  return importRows(parseCsv(text), userId, defaultCurrency, fileName);
}

/** Import transactions from a raw .xls or .xlsx workbook buffer. */
export async function importTransactionsXlsx(
  buffer: Buffer,
  userId: string,
  defaultCurrency = "INR",
  fileName = "transactions.xlsx"
): Promise<ImportResult> {
  const rows = fileName.toLowerCase().endsWith(".xls") ? xlsToRows(buffer) : await xlsxToRows(buffer);
  return importRows(rows, userId, defaultCurrency, fileName);
}

/** Parse app exports and recognized bank statements without writing data. */
export async function previewTransactionsCsv(text: string, fileName: string, userId: string, timeZone = "UTC"): Promise<ImportPreview> {
  return previewRows(parseCsv(text), fileName, userId, timeZone);
}

export async function previewTransactionsXlsx(buffer: Buffer, fileName: string, userId: string, timeZone = "UTC"): Promise<ImportPreview> {
  return previewRows(fileName.toLowerCase().endsWith(".xls") ? xlsToRows(buffer) : await xlsxToRows(buffer), fileName, userId, timeZone);
}

/** Extract the Federal Bank table from a password-protected PDF using its column positions. */
export async function previewTransactionsPdf(buffer: Buffer, fileName: string, userId: string, timeZone = "UTC", password?: string): Promise<ImportPreview> {
  let rows: string[][];
  try {
    const document = await pdfjs.getDocument({ data: buffer, password, useSystemFonts: true }).promise;
    rows = [["Federal Bank Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Balance"]];
    for (let number = 1; number <= document.numPages; number += 1) {
      const content = await (await document.getPage(number)).getTextContent();
      const lines = new Map<number, { x: number; text: string }[]>();
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = Math.round(item.transform[5] * 10) / 10;
        const line = lines.get(y) ?? [];
        line.push({ x: item.transform[4], text: item.str.trim() });
        lines.set(y, line);
      }
      const ordered = [...lines.entries()].sort((a, b) => b[0] - a[0]).map(([, items]) => items.sort((a, b) => a.x - b.x));
      for (const line of ordered) {
        const dateCell = line.find((item) => item.x < 70 && /^\d{2}-[A-Z]{3}-\d{4}$/i.test(item.text));
        const description = line.filter((item) => item.x >= 120 && item.x < 265).map((item) => item.text).filter(Boolean).join(" ");
        if (!dateCell) {
          if (description && rows.length > 1 && line[0]?.x >= 120 && line[0]?.x < 265) rows[rows.length - 1][1] += ` ${description}`;
          continue;
        }
        const amounts = line.filter((item) => item.x >= 410 && item.x < 520 && /^\d[\d,]*\.\d{2}$/.test(item.text));
        const withdrawal = amounts.find((item) => item.x < 470)?.text ?? "";
        const deposit = amounts.find((item) => item.x >= 470)?.text ?? "";
        const balance = line.find((item) => item.x >= 518 && item.x < 560 && /^\d[\d,]*\.\d{2}$/.test(item.text))?.text ?? "";
        rows.push([dateCell.text, description, withdrawal, deposit, balance]);
      }
    }
  } catch {
    throw new HttpError(400, "Could not open this PDF. Check its password, or export the statement as CSV/XLSX.");
  }
  if (rows.length === 1) throw new HttpError(400, "This PDF has no readable Federal Bank transaction rows. Scanned statements need OCR.");
  for (const row of rows.slice(1)) {
    const parts = row[0].match(/^(\d{2})-([A-Z]{3})-(\d{4})$/i);
    if (parts) row[0] = `${parts[3]}-${String(new Date(`${parts[2]} 1, 2000`).getMonth() + 1).padStart(2, "0")}-${parts[1]}`;
  }
  return previewRows(rows, fileName, userId, timeZone);
}

/** Read legacy .xls and modern .xlsx bank workbooks into a string matrix. */
function xlsToRows(buffer: Buffer): string[][] {
  const workbook = XLS.read(buffer, { type: "buffer", cellDates: true });
  const sheet = workbook.SheetNames.map((name) => workbook.Sheets[name]).find((candidate) => {
    if (!candidate) return false;
    const matrix = XLS.utils.sheet_to_json<unknown[]>(candidate, { header: 1, raw: true, defval: "" });
    const headers = (matrix[0] ?? []).map((cell) => String(cell ?? "").trim().toLowerCase());
    return BANK_ADAPTERS.some((adapter) => adapter.matches(headers));
  }) ?? workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
  return XLS.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" }).map((row) =>
    row.map((cell) => {
      if (!(cell instanceof Date)) return String(cell ?? "").trim();
      const iso = cell.toISOString();
      return iso.slice(11, 23) === "00:00:00.000" ? iso.slice(0, 10) : iso;
    })
  ).filter((row) => row.some((cell) => cell !== ""));
}

/** Commit the reviewed preview rows through the same validation/import path. */
export async function commitImportPreview(
  input: unknown,
  userId: string,
  defaultCurrency = "INR",
  fileName = "reviewed-import.csv",
  learnRulesInput: unknown = [],
  totalOverride?: number,
  previewFailed: { row: number; error: string }[] = [],
  previewRecurringDuplicates: ImportRecurringDuplicate[] = []
): Promise<ImportResult> {
  if (!Array.isArray(input) || input.length > 5000) throw new HttpError(400, "Invalid import rows");
  const headers = ["Date", "Type", "Amount", "Currency", "Account", "To Account", "Category", "Payee", "Note", "Tags", "Bank"];
  const rows = [headers];
  for (const value of input) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "Invalid import row");
    const row = value as Record<string, unknown>;
    const tags = Array.isArray(row.tags) ? row.tags.map(String).join(",") : String(row.tags ?? "");
    rows.push([
      String(row.date ?? ""), String(row.type ?? ""), String(row.amount ?? ""), String(row.currency ?? ""),
      String(row.account ?? ""), String(row.toAccount ?? ""), String(row.category ?? ""),
      String(row.payee ?? ""), String(row.note ?? ""), tags, String(row.bank ?? "*"),
    ]);
  }
  const learnRules = Array.isArray(learnRulesInput) ? learnRulesInput : [];
  const result = await importRows(rows, userId, defaultCurrency, fileName, learnRules);
  if (Number.isInteger(totalOverride) && (totalOverride as number) >= rows.length - 1) result.total = totalOverride as number;
  result.failed = [...previewFailed, ...result.failed];
  result.recurringDuplicates = previewRecurringDuplicates;
  if (result.batchId && Number.isInteger(totalOverride)) {
    await ImportBatch.updateOne(
      { _id: result.batchId, user: new Types.ObjectId(userId) },
      { $set: { total: totalOverride, failed: result.failed.length + previewRecurringDuplicates.length } }
    );
  }
  return result;
}

export function normalizeMerchantKey(note: string, payee: string): string {
  const raw = (payee || note).trim().toUpperCase();
  if (!raw) return "";
  if (/^(?:ATW|ATM)\b/.test(raw) || /CASH WITHDRAWAL/.test(raw)) return "ATM CASH WITHDRAWAL";
  if (/^ACH\s+D\b/.test(raw) && /CAPFLOAT/.test(raw)) return "ACH D-TP EMANDATE CAPFLOAT";
  // IDFC uses slash-delimited UPI/IMPS/NEFT narrations with a reference ID
  // before the counterparty. Prefer the counterparty segment explicitly.
  const idfcNarration = raw.match(/^UPI\/(?:DR|CR)\/[^/]+\/([^/]+)/) ??
    raw.match(/^IMPS-OPM\/[^/]+\/([^/]+)/) ??
    raw.match(/^NEFT\/[^/]+\/([^/]+)/);
  const readableRaw = idfcNarration?.[1] ?? raw;
  // Keep readable merchant/counterparty text and discard UPI handles, masked IDs,
  // IFSC/bank codes, long reference numbers, and generic payment channel tails.
  const parts = readableRaw.replace(/^(?:UPI|IMPS|NEFT|RTGS|POS|NACH|ACH)[\s*:/-]*/i, "")
    .split(/[-|/]+/).map((part) => part.replace(/\*/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const generic = /^(PAYMENT FROM PHONE|PAYMENT FROM MOBILE|PAYMENT|TRANSFER|UPI|IMPS|NEFT|RTGS|P2P|VIA RAZORPAY|PAY VIA RAZORPAY|INB|MOB|REF(?:ERENCE)?\s*\d*)$/;
  const readable = parts.filter((part) => !generic.test(part) && !/^[A-Z0-9*._+-]*\d[A-Z0-9*._+-]*$/.test(part) && !/^[A-Z]{4}0[A-Z0-9]{6,}$/.test(part));
  let merchant = readable[0] ?? "";
  // Some narrations put channel words before the merchant (e.g. AUTOPAY-Netflix).
  if (/^(AUTOPAY|MANDATE|CARD|POS)$/i.test(merchant)) merchant = readable.slice(1).find((p) => !/^(AUTOPAY|MANDATE|CARD|POS)$/i.test(p)) ?? "";
  merchant = merchant.replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (merchant.length < 3 || /^(PAYMENT|TRANSFER|CASH|UPI|IMPS|NEFT|RTGS|ATM)$/.test(merchant)) return "";
  return merchant.slice(0, 100);
}

interface BankAdapter {
  id: string;
  account: string;
  matches(headers: string[]): boolean;
  date(headers: string[]): number;
  description(headers: string[]): number;
  debit(headers: string[]): number;
  credit(headers: string[]): number;
  signedAmount?: (headers: string[]) => number;
  accountColumn?: (headers: string[]) => number;
  directionColumn?: (headers: string[]) => number;
}

const BANK_ADAPTERS: BankAdapter[] = [
  {
    id: "HDFC", account: "HDFC Bank",
    matches: (h) => h.some((x) => x === "date" || x.includes("transaction date")) && h.some((x) => /narration/.test(x)) && h.some((x) => /withdrawal/.test(x)) && h.some((x) => /deposit/.test(x)),
    date: (h) => h.findIndex((x) => x === "date" || x.includes("transaction date")),
    description: (h) => h.findIndex((x) => /narration/.test(x)),
    debit: (h) => h.findIndex((x) => /withdrawal/.test(x)),
    credit: (h) => h.findIndex((x) => /deposit/.test(x)),
  },
  {
    id: "IDFC", account: "IDFC FIRST Bank",
    matches: (h) => h.some((x) => x === "date" || x.includes("transaction date")) && h.some((x) => /particulars|transaction details|transaction description/.test(x)) && h.some((x) => /^(?:debit|debit amount|withdrawal amt?\.?|dr)$/.test(x)) && h.some((x) => /^(?:credit|credit amount|deposit amt?\.?|cr)$/.test(x)),
    date: (h) => h.findIndex((x) => x === "date" || x.includes("transaction date")),
    description: (h) => h.findIndex((x) => /particulars|transaction details|transaction description/.test(x)),
    debit: (h) => h.findIndex((x) => /debit/.test(x)),
    credit: (h) => h.findIndex((x) => /credit/.test(x)),
  },
  {
    id: "FEDERAL", account: "Federal Bank",
    matches: (h) => h.some((x) => x === "date" || x.includes("transaction date") || x.includes("federal bank date")) && h.some((x) => /narration|particulars|description/.test(x)) && h.some((x) => /debit|withdrawal/.test(x)) && h.some((x) => /credit|deposit/.test(x)),
    date: (h) => h.findIndex((x) => x === "date" || x.includes("transaction date") || x.includes("federal bank date")),
    description: (h) => h.findIndex((x) => /narration|particulars|description/.test(x)),
    debit: (h) => h.findIndex((x) => /debit|withdrawal/.test(x)),
    credit: (h) => h.findIndex((x) => /credit|deposit/.test(x)),
  },
  {
    id: "PAYTM", account: "Paytm",
    matches: (h) => h.some((x) => x === "date") && h.some((x) => /transaction details/.test(x)) && h.some((x) => x === "amount") && h.some((x) => /your account/.test(x)),
    date: (h) => h.findIndex((x) => x === "date"),
    description: (h) => h.findIndex((x) => /transaction details/.test(x)),
    debit: () => -1,
    credit: () => -1,
    signedAmount: (h) => h.findIndex((x) => x === "amount"),
    accountColumn: (h) => h.findIndex((x) => /your account/.test(x)),
  },
  {
    id: "PHONEPE", account: "",
    matches: (h) => h.some((x) => x === "date") && h.some((x) => /transaction details/.test(x)) && h.some((x) => /transaction type/.test(x)) && h.some((x) => /credit\/debit instrument/.test(x)) && h.some((x) => x === "amount"),
    date: (h) => h.findIndex((x) => x === "date"),
    description: (h) => h.findIndex((x) => /transaction details/.test(x)),
    debit: () => -1,
    credit: () => -1,
    signedAmount: (h) => h.findIndex((x) => x === "amount"),
    directionColumn: (h) => h.findIndex((x) => /transaction type/.test(x)),
  },
];

async function previewRows(rows: string[][], fileName: string, userId: string, timeZone: string): Promise<ImportPreview> {
  if (!rows.length) throw new HttpError(400, "The file is empty");
  const bankHeaderIndex = rows.findIndex((r) => BANK_ADAPTERS.some((adapter) => adapter.matches(r.map((x) => x.trim().toLowerCase()))));
  const headerLabels = bankHeaderIndex >= 0 ? rows[bankHeaderIndex].map((x) => x.trim().toLowerCase()) : [];
  const bankAdapter = BANK_ADAPTERS.find((adapter) => adapter.matches(headerLabels));
  const bankStatement = Boolean(bankAdapter);
  const headerIndex = bankStatement ? bankHeaderIndex : 0;
  const header = rows[headerIndex].map((h) => h.trim().toLowerCase());
  const col: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = HEADER_ALIASES[h];
    if (key && !(key in col)) col[key] = i;
  });
  if (bankStatement) {
    col.date = bankAdapter!.date(header);
    col.note = bankAdapter!.description(header);
    col.withdrawal = bankAdapter!.debit(header);
    col.deposit = bankAdapter!.credit(header);
    if (bankAdapter!.signedAmount) col.signedAmount = bankAdapter!.signedAmount(header);
    if (bankAdapter!.accountColumn) col.sourceAccount = bankAdapter!.accountColumn(header);
    if (bankAdapter!.directionColumn) col.direction = bankAdapter!.directionColumn(header);
  } else {
    const missing = REQUIRED.filter((r) => !(r in col));
    if (missing.length) throw new HttpError(400, `Missing required column(s): ${missing.join(", ")}`);
  }

  let safeTimeZone = timeZone;
  try { new Intl.DateTimeFormat("en", { timeZone: safeTimeZone }); }
  catch { safeTimeZone = "UTC"; }
  const [rules, categories] = await Promise.all([
    ImportCategoryRule.find({ $or: [{ user: new Types.ObjectId(userId) }, { user: null }] }).lean(),
    Category.find({ user: new Types.ObjectId(userId) }).select("_id name type").lean(),
  ]);
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));
  const ruleByKey = new Map(rules.map((rule) => [`${rule.bank ?? "*"}|${rule.type}|${rule.currency}|${rule.merchantKey}`, rule]));
  const bankName = bankAdapter?.id ?? "";
  const start = headerIndex + 1;
  const sourceDateKeys = rows.slice(start).flatMap((source) => {
    const raw = source[col.date] ?? "";
    const date = parseImportDate(raw, bankStatement);
    return date ? [importDateKey(raw, date, bankStatement, safeTimeZone)] : [];
  }).sort();
  let recurringKeys = new Set<string>();
  if (sourceDateKeys.length) {
    const from = new Date(`${sourceDateKeys[0]}T00:00:00.000Z`);
    const to = new Date(`${sourceDateKeys[sourceDateKeys.length - 1]}T00:00:00.000Z`);
    from.setUTCDate(from.getUTCDate() - 1);
    to.setUTCDate(to.getUTCDate() + 2);
    const recurringTransactions = await Transaction.find({
      user: new Types.ObjectId(userId), recurring: { $ne: null }, date: { $gte: from, $lt: to },
    }).select("date amount type currency").lean();
    recurringKeys = new Set(recurringTransactions.map((transaction) =>
      `${calendarDateKey(new Date(transaction.date), safeTimeZone)}|${transaction.type}|${Math.round(transaction.amount * 100)}|${String(transaction.currency || "INR").toUpperCase()}`
    ));
  }
  const preview: ImportPreview = {
    fileName, total: 0, sourceTotal: 0, sourceAmountTotal: 0, convertedAmountTotal: 0, recurringDuplicateAmountTotal: 0,
    bank: bankAdapter?.id ?? null,
    rows: [], failed: [], recurringDuplicates: [],
  };
  for (let i = start; i < rows.length; i += 1) {
    const source = rows[i];
    const cell = (key: string) => (key in col ? (source[col[key]] ?? "").trim() : "");
    if (bankStatement && source.some((v) => /^(?:STATEMENT SUMMARY|TOTAL\b|END OF THE STATEMENT)/i.test(v.trim()))) break;
    if (bankStatement && /^(\*|opening balance|closing balance|brought forward|carried forward)/i.test(cell("note"))) continue;
    let signedAmount = bankStatement && bankAdapter!.signedAmount ? Number(cell("signedAmount").replace(/[^0-9.-]/g, "")) : null;
    if (signedAmount !== null && bankAdapter!.directionColumn && /^(?:DEBIT|DR)$/i.test(cell("direction"))) signedAmount = -Math.abs(signedAmount);
    const bankDebit = bankStatement ? signedAmount !== null ? Math.max(0, -signedAmount) : Math.abs(parseAmount(cell("withdrawal"))) : 0;
    const bankCredit = bankStatement ? signedAmount !== null ? Math.max(0, signedAmount) : Math.abs(parseAmount(cell("deposit"))) : 0;
    if (bankStatement && bankDebit === 0 && bankCredit === 0) continue;
    if (bankStatement) {
      preview.sourceTotal += 1;
      preview.sourceAmountTotal += bankDebit > 0 ? bankDebit : bankCredit;
    }
    if (!source.some((v) => v.trim())) continue;
    if (!bankStatement && headerIndex === 0 && source === rows[0]) continue;
    if (!bankStatement) preview.sourceTotal += 1;
    const line = i + 1;
    try {
      let rawDate = cell("date");
      const date = parseImportDate(rawDate, bankStatement);
      if (!date) throw new Error(`Invalid date "${cell("date")}"`);
      const dateKey = importDateKey(rawDate, date, bankStatement, safeTimeZone);

      let type = cell("type").toLowerCase();
      let amountText = cell("amount");
      let account = cell("account");
      let toAccount = cell("toAccount");
      let category = cell("category");
      let payee = cell("payee");
      let note = cell("note");
      let currency = cell("currency") || "INR";
      let tagsRaw = cell("tags");
      if (bankStatement) {
        const withdrawal = bankAdapter!.signedAmount ? bankDebit : parseAmount(cell("withdrawal"));
        const deposit = bankAdapter!.signedAmount ? bankCredit : parseAmount(cell("deposit"));
        if (withdrawal > 0) { type = "expense"; amountText = String(withdrawal); }
        else if (deposit > 0) { type = "income"; amountText = String(deposit); }
        else throw new Error("Missing withdrawal or deposit amount");
        account = (bankAdapter!.accountColumn ? cell("sourceAccount") : "") || bankAdapter!.account;
        note = cell("note");
        currency = "INR";
      }
      if (!( ["income", "expense", "transfer"] as string[]).includes(type)) {
        throw new Error(`Invalid type "${type}"`);
      }
      const amount = parseAmount(amountText);
      if (!(amount > 0)) throw new Error(`Invalid amount "${amountText}"`);
      if (!bankStatement) preview.sourceAmountTotal += amount;
      const duplicateKey = `${dateKey}|${type}|${Math.round(amount * 100)}|${currency.toUpperCase()}`;
      if (recurringKeys.has(duplicateKey)) {
        preview.total += 1;
        preview.recurringDuplicateAmountTotal += amount;
        preview.recurringDuplicates.push({
          row: line,
          date: dateKey,
          time: importTime(rawDate, date, safeTimeZone),
          amount,
          type: type as ImportRecurringDuplicate["type"],
          currency,
          note,
        });
        continue;
      }
      if (type === "transfer" && !toAccount) throw new Error("Transfer is missing a To Account");
      if (type === "transfer") category = "";
      const merchantKey = normalizeMerchantKey(note, payee);
      const legacyMerchantKey = merchantKey ? `UPI:${merchantKey}` : "";
      const rule = type === "transfer" || !merchantKey ? undefined :
        ruleByKey.get(`${bankName}|${type}|${currency.toUpperCase()}|${merchantKey}`) ??
        ruleByKey.get(`*|${type}|${currency.toUpperCase()}|${merchantKey}`) ??
        // Earlier app versions stored UPI merchants with a `UPI:` prefix and
        // no bank scope. Keep those user-confirmed choices working.
        ruleByKey.get(`*|${type}|${currency.toUpperCase()}|${legacyMerchantKey}`);
      const remembered = rule?.category ? categoryById.get(String(rule.category)) : undefined;
      const sharedName = rule?.categoryName ?? "";
      const sharedCategoryExists = categories.some((candidate) => candidate.type === type && candidate.name.trim().toLowerCase() === sharedName.trim().toLowerCase());
      const rememberedName = remembered?.name ?? (sharedCategoryExists ? sharedName : "");
      const heuristic = suggestCategory(note, payee, type, bankName);
      const statementCategory = bankStatement ? categoryFromStatementTags(tagsRaw, type, categories.map((item) => item.name)) : "";
      const suggestedCategory = category || statementCategory || rememberedName || (rule ? "" : heuristic);
      const categorySource: ImportPreviewRow["categorySource"] = category
        ? "file"
        : statementCategory
          ? "file"
        : rule
          ? (rememberedName ? "remembered" : "none")
          : heuristic ? "suggested" : "none";
      preview.total += 1;
      preview.convertedAmountTotal += amount;
      preview.rows.push({
        row: line,
        date: dateKey,
        time: importTime(rawDate, date, safeTimeZone),
        type: type as ImportPreviewRow["type"],
        amount,
        currency,
        account,
        toAccount,
        category: category || suggestedCategory,
        payee,
        note,
        tags: tagsRaw ? tagsRaw.split(/[\s,]+/).filter(Boolean) : [],
        suggestedCategory,
        groupKey: importGroupKey(note, payee),
        merchantKey,
        bank: bankName || "*",
        categorySource,
      });
    } catch (e) {
      preview.total += 1;
      preview.failed.push({ row: line, error: e instanceof Error ? e.message : "Invalid row" });
    }
  }
  if (preview.total === 0) throw new HttpError(400, "No transaction rows found in the file");
  return preview;
}

function categoryFromStatementTags(tags: string, type: string, categoryNames: string[]): string {
  if (type !== "expense" || !tags) return "";
  const labels = tags.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").replace(/[^\p{L}\p{N}& ]/gu, " ").trim().toLowerCase()).filter(Boolean);
  const aliases: Record<string, string[]> = {
    food: ["food & dining", "food", "dining"],
    groceries: ["groceries", "grocery"],
    fuel: ["fuel", "transport"],
    health: ["health", "medical"],
    shopping: ["shopping", "personal"],
    bills: ["bills & utilities", "bills", "utilities"],
    entertainment: ["entertainment"],
  };
  for (const label of labels) {
    const match = categoryNames.find((name) => name.trim().toLowerCase() === label) ??
      categoryNames.find((name) => (aliases[label] ?? []).includes(name.trim().toLowerCase()));
    if (match) return match;
  }
  return "";
}

/** Conservative merchant memory curated from docs/hdfc-category-memory.md. */
const SAFE_CATEGORY_MEMORY: { category: string; pattern: RegExp }[] = [
  { category: "Cash Withdrawal", pattern: /\b(?:ATW|ATM)\b|CASH WITHDRAWAL/ },
  { category: "Food & Dining", pattern: /ZOMATO|SWIGGY|RESTAURANT|CAFE|CAFÉ|CAFAE|CHICKEN|SOUP SHOP|WAFFLE|PIZZA|BURGER KING|MCDONALD|HOTEL|DINE HOUSE|SWEETS|THATTU|MURUGABHAVAN|NANDHANA PALACE|AMIRTHAM|THE PERFECT TEA|SRI MATHA SAGAR|MATHILI|KGN CHICKEN|SHRI GUPTA SWEETS/ },
  { category: "Health", pattern: /\bHOSP(?:ITAL)?\b|PHARMACY|MEDICAL|CLINIC|APOLLO PHARM/ },
  { category: "Fuel", pattern: /FUEL|PETROL|HPCL|IOCL|BHARAT PETROLEUM|SOWDAMBI[A-Z]* FUELS|SAKTHI FUELS/ },
  { category: "Groceries", pattern: /GROCERY|SUPERMARKET|MILK PARLOUR|FARM FRESH|BIGBASKET|RELIANCE FRESH|NANDINI MILK|KPN FARM FRESH/ },
  { category: "Subscriptions", pattern: /NETFLIX|SPOTIFY|YOUTUBE PREMIUM|GOOGLE PLAY|GOOGLE AUTOPAY/ },
  { category: "Insurance", pattern: /POLICYBAZAAR|INSURANCE PREMIUM/ },
  { category: "Personal Loan", pattern: /\bEMI\b|ACH D[\s-]*TP EMANDATE CAPFLOAT/ },
  { category: "Entertainment", pattern: /PLAYSTATION|STEAM GAMES|XBOX|CINEMA|BOOKMYSHOW/ },
];

function suggestCategory(note: string, payee: string, type: string, bank: string): string {
  if (type !== "expense") return "";
  const text = `${payee} ${note}`.toUpperCase();
  return (bank ? SAFE_CATEGORY_MEMORY : []).find((rule) => rule.pattern.test(text))?.category ?? "";
}

function importGroupKey(note: string, payee: string): string {
  const clean = (payee || note).trim();
  if (!clean) return "Unlabeled transactions";
  const merchant = normalizeMerchantKey(clean, "");
  if (/^ATM CASH WITHDRAWAL$/.test(merchant)) return "ATM cash withdrawals";
  if (/^ACH D-TP EMANDATE CAPFLOAT$/.test(merchant)) return "Loan or EMI payments";
  return merchant || "Needs review";
}
/** Shared core: map a header + data-row matrix into a user's transactions. */
async function importRows(
  rows: string[][],
  userId: string,
  defaultCurrency = "INR",
  fileName = "transactions.csv",
  learnRulesInput: unknown[] = []
): Promise<ImportResult> {
  const user = new Types.ObjectId(userId);
  if (rows.length < 2) {
    throw new HttpError(400, "The file has a header row but no data rows");
  }

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = HEADER_ALIASES[h];
    if (key && !(key in col)) col[key] = i;
  });

  const missing = REQUIRED.filter((r) => !(r in col));
  if (missing.length) {
    throw new HttpError(
      400,
      `Missing required column(s): ${missing.join(", ")}. Expected headers like: Date, Type, Amount, Account, Category.`
    );
  }

  // Hash the transaction-bearing columns while deliberately excluding category:
  // review users may refine category suggestions without making a duplicate
  // statement look like a new upload. The unique batch index closes races too.
  const identityFields = ["date", "type", "amount", "currency", "account", "toAccount", "payee", "note", "tags", "withdrawal", "deposit", "sourceAccount", "bank"];
  const identityRows = rows.slice(1).map((row) => identityFields.map((field) =>
    field in col ? (row[col[field]] ?? "").trim() : ""
  ));
  const contentHash = createHash("sha256").update(JSON.stringify(identityRows)).digest("hex");
  if (await ImportBatch.exists({ user, contentHash })) {
    throw new HttpError(409, "This statement has already been imported", "IMPORT_ALREADY_IMPORTED");
  }

  const [accounts, categories] = await Promise.all([
    Account.find({ user }).select("name").lean(),
    Category.find({ user }).select("name type").lean(),
  ]);
  const accountByName = new Map<string, Types.ObjectId>(
    accounts.map((a) => [a.name.trim().toLowerCase(), a._id as Types.ObjectId])
  );
  const categoryByKey = new Map<string, Types.ObjectId>(
    categories.map((c) => [`${c.type}:${c.name.trim().toLowerCase()}`, c._id as Types.ObjectId])
  );

  // Resolve new names to temporary ids while validating rows. Persisting them here
  // used to leave orphan accounts/categories behind when the row later failed.
  const pendingAccounts = new Map<string, { _id: Types.ObjectId; user: Types.ObjectId; name: string; type: "cash" }>();
  const pendingCategories = new Map<string, { _id: Types.ObjectId; user: Types.ObjectId; name: string; type: string; color: string }>();

  async function resolveAccount(name: string): Promise<Types.ObjectId> {
    const key = name.trim().toLowerCase();
    const existing = accountByName.get(key);
    if (existing) return existing;
    const id = new Types.ObjectId();
    pendingAccounts.set(String(id), { _id: id, user, name: name.trim(), type: "cash" });
    accountByName.set(key, id);
    return id;
  }

  async function resolveCategory(name: string, type: string): Promise<Types.ObjectId> {
    const key = `${type}:${name.trim().toLowerCase()}`;
    const existing = categoryByKey.get(key);
    if (existing) return existing;
    const color = CATEGORY_COLORS[pendingCategories.size % CATEGORY_COLORS.length];
    const id = new Types.ObjectId();
    pendingCategories.set(String(id), { _id: id, user, name: name.trim(), type, color });
    categoryByKey.set(key, id);
    return id;
  }

  const failed: { row: number; error: string }[] = [];
  const docs: Record<string, unknown>[] = [];
  const learned = new Map<string, { type: "income" | "expense"; currency: string; merchantKey: string; category: string; bank: string }>();
  const learnedToSave = new Map<string, { type: "income" | "expense"; currency: string; merchantKey: string; category: Types.ObjectId | null; categoryName: string; bank: string }>();

  for (const value of learnRulesInput) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const rule = value as Record<string, unknown>;
    const type = rule.type === "income" || rule.type === "expense" ? rule.type : null;
    const currency = String(rule.currency ?? "INR").trim().toUpperCase();
    const merchantKey = String(rule.merchantKey ?? "").trim().slice(0, 120);
    const bank = String(rule.bank ?? "*").trim().toUpperCase() || "*";
    if (!type || !merchantKey || !/^[A-Z]{3}$/.test(currency)) continue;
    learned.set(`${bank}|${type}|${currency}|${merchantKey}`, { type, currency, merchantKey, category: String(rule.category ?? "").trim().slice(0, 80), bank });
  }

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const cell = (k: string) => (k in col ? (row[col[k]] ?? "").trim() : "");
    const lineNo = r + 1; // 1-based, accounting for the header row
    try {
      const type = cell("type").toLowerCase();
      if (!["income", "expense", "transfer"].includes(type)) {
        throw new Error(`Invalid type "${cell("type")}" (expected income, expense or transfer)`);
      }
      const amount = parseAmount(cell("amount"));
      if (!(amount > 0)) throw new Error(`Invalid amount "${cell("amount")}"`);

      const date = parseDate(cell("date"));
      if (!date) throw new Error(`Invalid date "${cell("date")}"`);

      const accountName = cell("account") || (accounts[0]?.name ?? "Cash");
      const account = await resolveAccount(accountName);

      let toAccount: Types.ObjectId | null = null;
      let category: Types.ObjectId | null = null;

      if (type === "transfer") {
        const toName = cell("toAccount");
        if (!toName) throw new Error("Transfer is missing a To Account");
        toAccount = await resolveAccount(toName);
        if (String(toAccount) === String(account)) {
          throw new Error("Transfer source and destination accounts must differ");
        }
      } else {
        const catName = cell("category");
        if (catName) category = await resolveCategory(catName, type);
      }

      const tagsRaw = cell("tags");
      const tags = tagsRaw ? tagsRaw.split(/[\s,]+/).filter(Boolean) : [];
      const merchantKey = normalizeMerchantKey(cell("note"), cell("payee"));
      if ((type === "income" || type === "expense") && merchantKey) {
        const bank = String(cell("bank") || "*").trim().toUpperCase() || "*";
        const ruleKey = `${bank}|${type}|${(cell("currency") || defaultCurrency).toUpperCase()}|${merchantKey}`;
        const rule = learned.get(ruleKey);
        if (rule) {
          const key = `${type}:${rule.category.toLowerCase()}`;
          const categoryId = rule.category ? categoryByKey.get(key) : undefined;
          const selectedCategoryMatches = cell("category").trim().toLowerCase() === rule.category.toLowerCase();
          // Persist only choices present on the rows the user confirmed. Empty is
          // an intentional leave-uncategorized selection.
          if (selectedCategoryMatches && (!rule.category || categoryId)) {
            learnedToSave.set(`${rule.bank}|${type}|${rule.currency}|${merchantKey}`, {
              type: type as "income" | "expense", currency: rule.currency, merchantKey, category: categoryId ?? null,
              categoryName: rule.category, bank: rule.bank,
            });
          }
        }
      }

      docs.push({
        user,
        type,
        amount,
        account,
        toAccount,
        category,
        date,
        currency: cell("currency") || defaultCurrency,
        payee: cell("payee"),
        note: cell("note"),
        tags,
      });
    } catch (e) {
      failed.push({ row: lineNo, error: e instanceof Error ? e.message : "Invalid row" });
    }
  }

  let batchId: Types.ObjectId | null = null;
  let createdAccounts: string[] = [];
  let createdCategories: string[] = [];
  if (docs.length) {
    batchId = new Types.ObjectId();
    const usedAccounts = new Set(docs.flatMap((doc) => [String(doc.account), ...(doc.toAccount ? [String(doc.toAccount)] : [])]));
    const usedCategories = new Set(docs.flatMap((doc) => doc.category ? [String(doc.category)] : []));
    const accountDocs = [...pendingAccounts.values()].filter((a) => usedAccounts.has(String(a._id)));
    const categoryDocs = [...pendingCategories.values()].filter((c) => usedCategories.has(String(c._id)));
    for (const doc of docs) doc.importBatch = batchId;
    const batchData = {
      _id: batchId,
      user,
      fileName: fileName.slice(0, 255),
      contentHash,
      total: rows.length - 1,
      imported: docs.length,
      failed: failed.length,
      status: "processing" as const,
    };
    const writeBatch = async (session?: ClientSession) => {
      if (accountDocs.length) {
        if (session) await Account.insertMany(accountDocs, { session });
        else await Account.insertMany(accountDocs);
      }
      if (categoryDocs.length) {
        if (session) await Category.insertMany(categoryDocs, { session });
        else await Category.insertMany(categoryDocs);
      }
      const [batch] = session
        ? await ImportBatch.create([batchData], { session })
        : await ImportBatch.create([batchData]);
      if (session) await Transaction.insertMany(docs, { session });
      else await Transaction.insertMany(docs);
      batch.status = "complete";
      if (session) await batch.save({ session });
      else await batch.save();
    };
    const session = await mongoose.startSession();
    try {
      createdAccounts = accountDocs.map((a) => a.name);
      createdCategories = categoryDocs.map((c) => c.name);
      try {
        await session.withTransaction(() => writeBatch(session));
      } catch (error) {
        // Local standalone Mongo (including the in-memory API harness) doesn't
        // support multi-document transactions. Keep it usable with compensating
        // cleanup; replica-set deployments get crash-atomic commits.
        const failure = error as { code?: number; message?: string };
        const unsupported = failure?.code === 20 || /Transaction numbers are only allowed|replica set member or mongos/i.test(failure?.message ?? "");
        if (!unsupported) throw error;
        await writeBatch();
      }
      if (learnedToSave.size) {
        try {
          await ImportCategoryRule.bulkWrite([...learnedToSave.values()].map((rule) => ({
            updateOne: {
              // Shared, global consensus memory: write only after a confirmed import.
              filter: { user: null, type: rule.type, currency: rule.currency, merchantKey: rule.merchantKey, bank: rule.bank },
              update: { $set: { category: null, categoryName: rule.categoryName } },
              upsert: true,
            },
          })));
        } catch (error) {
          // The import is already committed; optional shared categorization memory
          // must not turn a successful financial import into an error response.
          console.error("[import] could not save learned category rules", error);
        }
      }
    } catch (error) {
      // Compensate every document written by this import. MongoDB deployments
      // without replica-set transactions can still reject insertMany after some
      // writes, so the batch and temporary reference documents are cleaned too.
      const cleanup = await Promise.allSettled([
        Transaction.deleteMany({ user, importBatch: batchId }),
        Category.deleteMany({ user, _id: { $in: categoryDocs.map((c) => c._id) } }),
        Account.deleteMany({ user, _id: { $in: accountDocs.map((a) => a._id) } }),
        ImportBatch.deleteOne({ _id: batchId, user }),
      ]);
      for (const result of cleanup) {
        if (result.status === "rejected") console.error("[import] compensating cleanup failed", result.reason);
      }
      const duplicate = error as { code?: number; keyPattern?: Record<string, unknown> };
      if (duplicate?.code === 11000 && duplicate.keyPattern?.contentHash) {
        throw new HttpError(409, "This statement has already been imported", "IMPORT_ALREADY_IMPORTED");
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  return {
    batchId: batchId ? String(batchId) : null,
    total: rows.length - 1,
    imported: docs.length,
    failed,
    createdCategories: [...new Set(createdCategories)],
    createdAccounts: [...new Set(createdAccounts)],
    learnedRules: learnedToSave.size,
    recurringDuplicates: [],
  };
}
