import { listCategories, listWalletBalances } from "../../db/queries";
import type { DbClient } from "../../db/types";
import { validateTransactionInput, type TransactionType } from "../../domain";
import type { ClockPort } from "../../sync/clock";
import { mutate } from "../../sync/mutate";
import { getRuntime } from "../../sync/runtime";

export interface ActionContext {
  db: DbClient;
  clock: ClockPort;
}

export interface SaveTransactionInput {
  id?: string;
  wallet_id: string;
  to_wallet_id: string | null;
  category_id: string | null;
  type: TransactionType;
  amount_minor: number;
  occurred_at: string;
  occurred_local_date: string;
  note: string | null;
}

export async function saveTransaction(
  input: SaveTransactionInput,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  const [wallets, categories] = await Promise.all([
    listWalletBalances(ctx.db, { includeArchived: true }),
    listCategories(ctx.db),
  ]);

  const trimmedNote = input.note?.trim() ?? null;
  const note = trimmedNote && trimmedNote.length > 0 ? trimmedNote : null;

  validateTransactionInput(
    {
      wallet_id: input.wallet_id,
      to_wallet_id: input.type === "transfer" ? input.to_wallet_id : null,
      category_id: input.type === "transfer" ? null : input.category_id,
      type: input.type,
      amount_minor: input.amount_minor,
      occurred_local_date: input.occurred_local_date,
      note,
    },
    wallets.map((w) => ({ id: w.id, currency: w.currency, deleted_at: null })),
    categories,
  );

  return mutate(
    ctx.db,
    ctx.clock,
    "transaction",
    {
      id: input.id,
      wallet_id: input.wallet_id,
      to_wallet_id: input.type === "transfer" ? input.to_wallet_id : null,
      category_id: input.type === "transfer" ? null : input.category_id,
      type: input.type,
      amount_minor: input.amount_minor,
      occurred_at: input.occurred_at,
      occurred_local_date: input.occurred_local_date,
      note,
    },
    { origin: "user" },
  );
}

export async function deleteTransaction(
  transactionId: string,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  return mutate(
    ctx.db,
    ctx.clock,
    "transaction",
    { id: transactionId },
    { remove: true, origin: "user" },
  );
}
