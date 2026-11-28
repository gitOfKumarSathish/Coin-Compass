import { Schema, model, type InferSchemaType } from "mongoose";

const importBatchSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    fileName: { type: String, required: true, trim: true },
    // Content identity prevents the same imported statement being posted twice.
    contentHash: { type: String, default: null, select: false },
    total: { type: Number, required: true },
    imported: { type: Number, required: true },
    failed: { type: Number, default: 0 },
    status: { type: String, enum: ["processing", "complete", "incomplete"], default: "processing" },
    revertedAt: { type: Date, default: null },
    revertedCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

importBatchSchema.index({ user: 1, createdAt: -1 });
importBatchSchema.index(
  { user: 1, contentHash: 1 },
  { unique: true, partialFilterExpression: { contentHash: { $type: "string" } } }
);

export type ImportBatchDoc = InferSchemaType<typeof importBatchSchema>;
export const ImportBatch = model("ImportBatch", importBatchSchema);
