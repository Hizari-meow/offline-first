import { findCategoryCascadeIds, listCategories } from "../../db/queries";
import type { DbClient } from "../../db/types";
import { validateCategoryName, validateCategoryPlacement, type CategoryType } from "../../domain";
import type { ClockPort } from "../../sync/clock";
import { mutate, mutateBatch, type MutateBatchItem } from "../../sync/mutate";
import { getRuntime } from "../../sync/runtime";

export interface ActionContext {
  db: DbClient;
  clock: ClockPort;
}

export interface SaveCategoryInput {
  id?: string;
  name: string;
  type: CategoryType;
  parent_id: string | null;
  icon?: string | null;
  color?: string | null;
}

export async function saveCategory(
  input: SaveCategoryInput,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  const name = validateCategoryName(input.name);
  const existingCategories = await listCategories(ctx.db);
  const candidateId = input.id ?? "__new_category__";
  validateCategoryPlacement(
    { id: candidateId, parent_id: input.parent_id, type: input.type },
    existingCategories,
  );

  return mutate(
    ctx.db,
    ctx.clock,
    "category",
    {
      id: input.id,
      name,
      type: input.type,
      parent_id: input.parent_id,
      icon: input.icon ?? null,
      color: input.color ?? null,
    },
    { origin: "user" },
  );
}

/**
 * ADR-0003: Xóa mềm danh mục trong cùng 1 transaction:
 * - Danh mục bị xóa -> deleted_at (origin: "user")
 * - Danh mục con -> parent_id = null (origin: "cascade")
 * - Giao dịch liên quan -> category_id = null (Chưa phân loại, origin: "cascade")
 * - Ngân sách liên quan -> deleted_at (origin: "cascade")
 */
export async function deleteCategory(
  categoryId: string,
  ctx: ActionContext = getRuntime(),
): Promise<void> {
  const cascade = await findCategoryCascadeIds(ctx.db, categoryId);

  const batch: MutateBatchItem[] = [
    {
      entity: "category",
      patch: { id: categoryId },
      remove: true,
      origin: "user",
    },
    ...cascade.childCategoryIds.map((childId): MutateBatchItem => ({
      entity: "category",
      patch: { id: childId, parent_id: null },
      origin: "cascade",
    })),
    ...cascade.transactionIds.map((txId): MutateBatchItem => ({
      entity: "transaction",
      patch: { id: txId, category_id: null },
      origin: "cascade",
    })),
    ...cascade.budgetIds.map((budgetId): MutateBatchItem => ({
      entity: "budget",
      patch: { id: budgetId },
      remove: true,
      origin: "cascade",
    })),
  ];

  await mutateBatch(ctx.db, ctx.clock, batch);
}
