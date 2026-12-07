import { Share } from "react-native";
import type { DbExecutor } from "../../db/types";
import { buildTransactionsCsv, type CsvTransactionRow } from "../../domain";

export interface CsvExportResult {
  filename: string;
  csv: string;
  rowCount: number;
  fileUri: string | null;
}

export async function queryTransactionsForCsv(db: DbExecutor): Promise<CsvTransactionRow[]> {
  return db.getAllAsync<CsvTransactionRow>(
    `SELECT
       t.id,
       t.occurred_local_date AS date,
       t.occurred_at,
       t.type,
       t.amount_minor,
       COALESCE(w.currency, 'VND') AS currency,
       COALESCE(w.name, '') AS wallet_name,
       tw.name AS to_wallet_name,
       c.name AS category_name,
       t.note
     FROM transactions t
     LEFT JOIN wallets w ON w.id = t.wallet_id
     LEFT JOIN wallets tw ON tw.id = t.to_wallet_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL
     ORDER BY t.occurred_at DESC, t.id DESC`,
  );
}

export async function exportTransactionsCsv(
  db: DbExecutor,
  nowDate = new Date(),
): Promise<CsvExportResult> {
  const rows = await queryTransactionsForCsv(db);
  const csv = buildTransactionsCsv(rows);
  const stamp = nowDate.toISOString().slice(0, 10);
  return {
    filename: `expense-tracker-${stamp}.csv`,
    csv,
    rowCount: rows.length,
    fileUri: null,
  };
}

export async function shareTransactionsCsv(result: {
  filename: string;
  csv: string;
}): Promise<boolean> {
  const res = await Share.share({
    title: result.filename,
    message: result.csv,
  });
  return res.action !== Share.dismissedAction;
}
