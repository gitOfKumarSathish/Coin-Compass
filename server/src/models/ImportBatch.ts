import { Schema, model, type InferSchemaType } from "mongoose";

const importBatchSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    fileName: { type: String, required: true, trim: true },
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

export type ImportBatchDoc = InferSchemaType<typeof importBatchSchema>;
export const ImportBatch = model("ImportBatch", importBatchSchema);
