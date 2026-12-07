import { z } from "zod";
import { HLC_FORMAT_REGEX } from "./hlc";

export const hlcSchema = z.string().regex(HLC_FORMAT_REGEX, "INVALID_HLC");

/** Trần số nguyên tiền tệ (10^12) để các phép nhân ngưỡng (* 5, * 1000) luôn nằm trong MAX_SAFE_INTEGER (ADR-0014). */
export const MAX_MONEY_MINOR = 1_000_000_000_000;

const isoDateTimeSchema = z.iso.datetime({ offset: true });
const isoLocalDateSchema = z.iso.date();
const periodMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "INVALID_PERIOD");

const baseRecordShape = {
  id: z.uuid(),
  deleted_at: isoDateTimeSchema.nullable(),
  field_clock: z.record(z.string(), hlcSchema),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
};

export const transactionSchema = z
  .object({
    ...baseRecordShape,
    wallet_id: z.uuid(),
    to_wallet_id: z.uuid().nullable(),
    category_id: z.uuid().nullable(),
    type: z.enum(["income", "expense", "transfer"]),
    amount_minor: z.number().int().positive().max(MAX_MONEY_MINOR),
    occurred_at: isoDateTimeSchema,
    occurred_local_date: isoLocalDateSchema,
    note: z.string().max(500).nullable(),
  })
  .superRefine((tx, ctx) => {
    if (tx.type === "transfer") {
      if (tx.to_wallet_id === null) {
        ctx.addIssue({
          code: "custom",
          path: ["to_wallet_id"],
          message: "Transfer requires to_wallet_id",
        });
      } else if (tx.to_wallet_id === tx.wallet_id) {
        ctx.addIssue({
          code: "custom",
          path: ["to_wallet_id"],
          message: "Transfer destination wallet must differ from source wallet",
        });
      }
      if (tx.category_id !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["category_id"],
          message: "Transfer cannot belong to a category",
        });
      }
    } else if (tx.to_wallet_id !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["to_wallet_id"],
        message: "Only transfer transactions may set to_wallet_id",
      });
    }
  });

export const walletSchema = z.object({
  ...baseRecordShape,
  name: z.string().min(1).max(60),
  currency: z.string().length(3),
  opening_balance_minor: z.number().int().min(-MAX_MONEY_MINOR).max(MAX_MONEY_MINOR),
  archived: z.boolean(),
});

export const categorySchema = z.object({
  ...baseRecordShape,
  name: z.string().min(1).max(60),
  type: z.enum(["income", "expense"]),
  icon: z.string().max(64).nullable(),
  color: z.string().max(32).nullable(),
  parent_id: z.uuid().nullable(),
});

export const budgetSchema = z.object({
  ...baseRecordShape,
  category_id: z.uuid(),
  period: periodMonthSchema,
  limit_minor: z.number().int().positive().max(MAX_MONEY_MINOR),
});

export const recordSchemas = {
  transaction: transactionSchema,
  wallet: walletSchema,
  category: categorySchema,
  budget: budgetSchema,
} as const;

export const outboxOpSchema = z.discriminatedUnion("entity", [
  z.object({ opId: z.uuid(), entity: z.literal("transaction"), payload: transactionSchema }),
  z.object({ opId: z.uuid(), entity: z.literal("wallet"), payload: walletSchema }),
  z.object({ opId: z.uuid(), entity: z.literal("category"), payload: categorySchema }),
  z.object({ opId: z.uuid(), entity: z.literal("budget"), payload: budgetSchema }),
]);

export const pushRequestSchema = z.object({
  deviceId: z.string().min(1).max(128),
  ops: z.array(outboxOpSchema).max(200),
});

export const pullQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
