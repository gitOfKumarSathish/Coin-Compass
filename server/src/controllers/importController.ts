import type { Request, Response } from "express";
import { getSettings } from "../models/Settings";
import {
  commitImportPreview,
  importTransactionsCsv,
  importTransactionsXlsx,
  previewTransactionsCsv,
  previewTransactionsXlsx,
  previewTransactionsPdf,
} from "../services/importService";
import { userId } from "../middleware/auth";
import { HttpError } from "../middleware/errorHandler";
import { Types } from "mongoose";
import { ImportBatch } from "../models/ImportBatch";
import { Transaction } from "../models/Transaction";

/** Modern .xlsx is ZIP; legacy .xls is an OLE compound document. */
function isExcelWorkbook(buf: Buffer): boolean {
  const isXlsx = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isXls = buf.length >= 8 && Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).equals(buf.subarray(0, 8));
  return isXlsx || isXls;
}

/** Import transactions from a raw CSV or .xlsx body (sent as the request body bytes). */
export async function importFile(req: Request, res: Response) {
  const buf: Buffer = Buffer.isBuffer(req.body)
    ? req.body
    : typeof req.body === "string"
      ? Buffer.from(req.body, "utf8")
      : Buffer.alloc(0);
  if (buf.length === 0) throw new HttpError(400, "No file content provided");

  const uid = userId(req);
  const settings = await getSettings(uid);
  const currency = settings.baseCurrency ?? "INR";
  const name = uploadName(req, isExcelWorkbook(buf) ? "transactions.xlsx" : "transactions.csv");
  const isSpreadsheet = isExcelWorkbook(buf) || /\.xlsx?$/i.test(name);

  const result = isSpreadsheet
    ? await importTransactionsXlsx(buf, uid, currency, name)
    : await importTransactionsCsv(buf.toString("utf8"), uid, currency, name);

  res.json(result);
}

/** Parse an upload for review without creating accounts, categories, or transactions. */
export async function previewImportFile(req: Request, res: Response) {
  const buf: Buffer = Buffer.isBuffer(req.body)
    ? req.body
    : typeof req.body === "string"
      ? Buffer.from(req.body, "utf8")
      : Buffer.alloc(0);
  if (!buf.length) throw new HttpError(400, "No file content provided");
  const name = uploadName(req, isExcelWorkbook(buf) ? "transactions.xlsx" : "transactions.csv");
  const isSpreadsheet = isExcelWorkbook(buf) || /\.xlsx?$/i.test(name);
  const timeZone = req.header("x-client-timezone") || "UTC";
  const isPdf = /\.pdf$/i.test(name) || (buf[0] === 0x25 && buf.subarray(1, 4).toString("ascii") === "PDF");
  const preview = isPdf
    ? await previewTransactionsPdf(buf, name, userId(req), timeZone, req.header("x-pdf-password"))
    : isSpreadsheet
    ? await previewTransactionsXlsx(buf, name, userId(req), timeZone)
    : await previewTransactionsCsv(buf.toString("utf8"), name, userId(req), timeZone);
  res.json(preview);
}

/** Commit only the rows and categories confirmed in the review screen. */
export async function commitImport(req: Request, res: Response) {
  const rows = req.body?.rows;
  if (!Array.isArray(rows)) throw new HttpError(400, "Import rows are required");
  const settings = await getSettings(userId(req));
  const fileName = typeof req.body?.fileName === "string"
    ? req.body.fileName.replace(/[\\/\0]/g, "_").slice(0, 255) || "reviewed-import.csv"
    : "reviewed-import.csv";
  const total = Number.isInteger(req.body?.total) ? req.body.total as number : undefined;
  const failed = Array.isArray(req.body?.failed) ? req.body.failed as { row: number; error: string }[] : [];
  const recurringDuplicates = Array.isArray(req.body?.recurringDuplicates)
    ? req.body.recurringDuplicates
    : [];
  const result = await commitImportPreview(rows, userId(req), settings.baseCurrency ?? "INR", fileName, req.body?.learnRules, total, failed, recurringDuplicates);
  res.json(result);
}

function uploadName(req: Request, fallback: string): string {
  const raw = req.header("x-upload-filename") || fallback;
  // The header is user supplied. Keep only a plain filename and cap its length.
  return raw.replace(/[\\/\0]/g, "_").slice(0, 255) || fallback;
}

/** Recent import batches with active and trashed transaction counts. */
export async function listImportBatches(req: Request, res: Response) {
  const uid = userId(req);
  const batches = await ImportBatch.find({ user: uid }).sort({ createdAt: -1 }).limit(20).lean();
  const counts = await Promise.all(
    batches.map(async (batch) => {
      const [active, deleted] = await Promise.all([
        Transaction.countDocuments({ user: uid, importBatch: batch._id }),
        Transaction.countDocuments({
          user: uid,
          importBatch: batch._id,
          deletedAt: { $ne: null },
          importBatchRevertedAt: { $ne: null },
        }).setOptions({ withDeleted: true }),
      ]);
      return { ...batch, active, deleted };
    })
  );
  res.json(counts);
}

/** Move every side-effect-free transaction from this import into Recently Deleted. */
export async function revertImportBatch(req: Request, res: Response) {
  const uid = userId(req);
  if (!Types.ObjectId.isValid(req.params.id)) throw new HttpError(400, "Invalid import id");
  const batch = await ImportBatch.findOne({ _id: req.params.id, user: uid });
  if (!batch) throw new HttpError(404, "Import not found");

  const live = await Transaction.find({ user: uid, importBatch: batch._id }).select(
    "loan goal credit holding split stockLot stockSale fundLot fundRedemption"
  );
  const linked = live.filter((txn) =>
    [txn.loan, txn.goal, txn.credit, txn.holding, txn.split, txn.stockLot, txn.stockSale, txn.fundLot, txn.fundRedemption].some(
      Boolean
    )
  );
  if (linked.length) {
    throw new HttpError(
      409,
      `This import has ${linked.length} transaction(s) linked to other records. Unlink them before reversing the import.`
    );
  }

  const now = new Date();
  const result = await Transaction.updateMany(
    { user: uid, importBatch: batch._id, deletedAt: null },
    { $set: { deletedAt: now, importBatchRevertedAt: now } }
  );
  batch.revertedAt = now;
  batch.revertedCount = result.modifiedCount;
  await batch.save();
  res.json({ ok: true, reverted: result.modifiedCount, batchId: String(batch._id) });
}

/** Restore all transactions moved to trash by reversing this import. */
export async function restoreImportBatch(req: Request, res: Response) {
  const uid = userId(req);
  if (!Types.ObjectId.isValid(req.params.id)) throw new HttpError(400, "Invalid import id");
  const batch = await ImportBatch.findOne({ _id: req.params.id, user: uid });
  if (!batch) throw new HttpError(404, "Import not found");
  const result = await Transaction.updateMany(
    {
      user: uid,
      importBatch: batch._id,
      deletedAt: { $ne: null },
      importBatchRevertedAt: { $ne: null },
    },
    { $set: { deletedAt: null, importBatchRevertedAt: null } }
  ).setOptions({ withDeleted: true });
  batch.revertedAt = null;
  batch.revertedCount = 0;
  await batch.save();
  res.json({ ok: true, restored: result.modifiedCount, batchId: String(batch._id) });
}
