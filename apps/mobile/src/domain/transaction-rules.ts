import { isValidLocalDate } from "./dates";
import { assertAmountMinor } from "./money";
import type { CategoryType } from "./category-rules";

export type TransactionType = "income" | "expense" | "transfer";

export interface WalletRef {
  id: string;
  currency: string;
  deleted_at: string | null;
}

export interface CategoryRef {
  id: string;
  type: CategoryType;
  deleted_at: string | null;
}

export interface TransactionValidationInput {
  wallet_id: string;
  to_wallet_id: string | null;
  category_id: string | null;
  type: TransactionType;
  amount_minor: number;
  occurred_local_date: string;
  note: string | null;
}

export function validateTransactionInput(
  input: TransactionValidationInput,
  wallets: WalletRef[],
  categories: CategoryRef[],
): void {
  assertAmountMinor(input.amount_minor);

  if (!isValidLocalDate(input.occurred_local_date)) {
    throw new Error("Ngày giao dịch không hợp lệ (YYYY-MM-DD)");
  }

  if (input.note !== null && input.note.length > 500) {
    throw new Error("Ghi chú tối đa 500 ký tự");
  }

  const sourceWallet = wallets.find((w) => w.id === input.wallet_id && w.deleted_at === null);
  if (!sourceWallet) {
    throw new Error("Ví nguồn không tồn tại hoặc đã bị xóa");
  }

  if (input.type === "transfer") {
    if (!input.to_wallet_id) {
      throw new Error("Giao dịch chuyển ví bắt buộc có ví đích");
    }
    if (input.to_wallet_id === input.wallet_id) {
      throw new Error("Ví nguồn và ví đích phải khác nhau");
    }
    if (input.category_id !== null) {
      throw new Error("Giao dịch chuyển ví không dùng danh mục");
    }
    const targetWallet = wallets.find((w) => w.id === input.to_wallet_id && w.deleted_at === null);
    if (!targetWallet) {
      throw new Error("Ví đích không tồn tại hoặc đã bị xóa");
    }
    if (targetWallet.currency !== sourceWallet.currency) {
      throw new Error("Không hỗ trợ chuyển ví khác loại tiền tệ");
    }
    return;
  }

  if (input.to_wallet_id !== null) {
    throw new Error("Chỉ giao dịch chuyển ví mới có ví đích");
  }

  if (input.category_id !== null) {
    const category = categories.find((c) => c.id === input.category_id && c.deleted_at === null);
    if (!category) {
      throw new Error("Danh mục không tồn tại hoặc đã bị xóa");
    }
    if (category.type !== input.type) {
      throw new Error("Loại danh mục không khớp với loại giao dịch");
    }
  }
}
