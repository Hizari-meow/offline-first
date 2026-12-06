import type { TransactionType } from "../../domain";
import type { DbExecutor, SqlParam } from "../types";

export interface TransactionCursor {
  occurred_local_date: string;
  id: string;
}

export interface TransactionRow {
  id: string;
  wallet_id: string;
  to_wallet_id: string | null;
  category_id: string | null;
  type: TransactionType;
  amount_minor: number;
  occurred_at: string;
  occurred_local_date: string;
  note: string | null;
  wallet_name: string;
  wallet_currency: string;
  to_wallet_name: string | null;
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
}

export interface TransactionPage {
  items: TransactionRow[];
  nextCursor: TransactionCursor | null;
  hasMore: boolean;
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

export async function listTransactionsPage(
  db: DbExecutor,
  options: {
    type?: TransactionType | "all";
    walletId?: string;
    search?: string;
    cursor?: TransactionCursor | null;
    limit?: number;
  } = {},
): Promise<TransactionPage> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const conditions: string[] = ["t.deleted_at IS NULL"];
  const params: SqlParam[] = [];

  if (options.type && options.type !== "all") {
    conditions.push("t.type = ?");
    params.push(options.type);
  }

  if (options.walletId) {
    conditions.push("(t.wallet_id = ? OR t.to_wallet_id = ?)");
    params.push(options.walletId, options.walletId);
  }

  const keyword = options.search?.trim();
  if (keyword) {
    conditions.push("t.note LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(keyword)}%`);
  }

  if (options.cursor) {
    conditions.push("(t.occurred_local_date, t.id) < (?, ?)");
    params.push(options.cursor.occurred_local_date, options.cursor.id);
  }

  params.push(limit + 1);

  const rows = await db.getAllAsync<TransactionRow>(
    `SELECT
       t.id,
       t.wallet_id,
       t.to_wallet_id,
       t.category_id,
       t.type,
       t.amount_minor,
       t.occurred_at,
       t.occurred_local_date,
       t.note,
       w.name AS wallet_name,
       w.currency AS wallet_currency,
       tw.name AS to_wallet_name,
       c.name AS category_name,
       c.color AS category_color,
       c.icon AS category_icon
     FROM transactions t
     JOIN wallets w ON w.id = t.wallet_id
     LEFT JOIN wallets tw ON tw.id = t.to_wallet_id
     LEFT JOIN categories c ON c.id = t.category_id AND c.deleted_at IS NULL
     WHERE ${conditions.join(" AND ")}
     ORDER BY t.occurred_local_date DESC, t.id DESC
     LIMIT ?`,
    ...params,
  );

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items,
    nextCursor:
      hasMore && last ? { occurred_local_date: last.occurred_local_date, id: last.id } : null,
    hasMore,
  };
}

export async function countLiveTransactionsForWallet(
  db: DbExecutor,
  walletId: string,
): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n
     FROM transactions
     WHERE deleted_at IS NULL AND (wallet_id = ? OR to_wallet_id = ?)`,
    walletId,
    walletId,
  );
  return row?.n ?? 0;
}
