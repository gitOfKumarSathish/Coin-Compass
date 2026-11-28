import { Schema, model, type InferSchemaType } from "mongoose";

const importCategoryRuleSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, enum: ["income", "expense"], required: true },
    currency: { type: String, required: true, uppercase: true, trim: true, default: "INR" },
    merchantKey: { type: String, required: true, trim: true },
    bank: { type: String, default: "*", trim: true },
    // null is a learned "leave uncategorized" choice that suppresses heuristics.
    category: { type: Schema.Types.ObjectId, ref: "Category", default: null },
  },
  { timestamps: true }
);

importCategoryRuleSchema.index({ user: 1, type: 1, currency: 1, merchantKey: 1, bank: 1 }, { unique: true });

export type ImportCategoryRuleDoc = InferSchemaType<typeof importCategoryRuleSchema>;
export const ImportCategoryRule = model("ImportCategoryRule", importCategoryRuleSchema);
