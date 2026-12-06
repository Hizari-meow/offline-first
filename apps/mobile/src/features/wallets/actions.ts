import { countLiveTransactionsForWallet } from "../../db/queries";
import type { DbClient } from "../../db/types";
import type { ClockPort } from "../../sync/clock";
import { mutate } from "../../sync/mutate";
import { getRuntime } from "../../sync/runtime";

export interface ActionContext {
  db: DbClient;
  clock: ClockPort;
}

export interface SaveWalletInput {
  id?: string;
  name: string;
  currency: string;
  opening_balance_minor: number;
  archived?: boolean;
}

export async function saveWallet(
  input: SaveWalletInput,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 60) {
    throw new Error("Tên ví phải từ 1 đến 60 ký tự");
  }
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("Mã tiền tệ phải gồm 3 ký tự (vd: VND, USD)");
  }
  if (!Number.isSafeInteger(input.opening_balance_minor)) {
    throw new Error("Số dư đầu kỳ phải là số nguyên");
  }

  return mutate(
    ctx.db,
    ctx.clock,
    "wallet",
    {
      id: input.id,
      name,
      currency,
      opening_balance_minor: input.opening_balance_minor,
      archived: input.archived ?? false,
    },
    { origin: "user" },
  );
}

export async function setWalletArchived(
  walletId: string,
  archived: boolean,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  return mutate(ctx.db, ctx.clock, "wallet", { id: walletId, archived }, { origin: "user" });
}

export async function deleteWallet(
  walletId: string,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  const txCount = await countLiveTransactionsForWallet(ctx.db, walletId);
  if (txCount > 0) {
    throw new Error(
      `Ví đang có ${txCount} giao dịch. Hãy dùng Lưu trữ (archive) thay vì xóa để bảo toàn lịch sử.`,
    );
  }
  return mutate(ctx.db, ctx.clock, "wallet", { id: walletId }, { remove: true, origin: "user" });
}
