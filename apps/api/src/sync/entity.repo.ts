import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { EntityName, SyncRecord } from "sync-core";

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  return value ? toIso(value) : null;
}

function toLocalDate(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function toClock(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw as Record<string, unknown>);
  return Object.fromEntries(entries.map(([k, v]) => [k, String(v)]));
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : String(value ?? fallback);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

export function normalizeRawPulledRecord(
  entity: EntityName,
  raw: Record<string, unknown>,
  serverVersion: number,
): SyncRecord & { server_version: number } {
  const base: SyncRecord & { server_version: number } = {
    id: String(raw.id),
    created_at: toIso(raw.created_at as string | Date),
    updated_at: toIso(raw.updated_at as string | Date),
    deleted_at: toNullableIso(raw.deleted_at as string | Date | null),
    field_clock: toClock(raw.field_clock),
    server_version: serverVersion,
  };

  if (entity === "wallet") {
    base.name = asString(raw.name);
    base.currency = asString(raw.currency).trim();
    base.opening_balance_minor = Number(raw.opening_balance_minor);
    base.archived = Boolean(raw.archived);
  } else if (entity === "category") {
    base.parent_id = asNullableString(raw.parent_id);
    base.name = asString(raw.name);
    base.type = asString(raw.type);
    base.icon = asNullableString(raw.icon);
    base.color = asNullableString(raw.color);
  } else if (entity === "budget") {
    base.category_id = asString(raw.category_id);
    base.period = asString(raw.period);
    base.limit_minor = Number(raw.limit_minor);
  } else {
    base.wallet_id = asString(raw.wallet_id);
    base.to_wallet_id = asNullableString(raw.to_wallet_id);
    base.category_id = asNullableString(raw.category_id);
    base.type = asString(raw.type);
    base.amount_minor = Number(raw.amount_minor);
    base.occurred_at = toIso(raw.occurred_at as string | Date);
    base.occurred_local_date = toLocalDate(raw.occurred_local_date as string | Date);
    base.note = asNullableString(raw.note);
  }

  return base;
}

@Injectable()
export class EntityRepo {
  async assertReferencesBelongToUser(
    tx: Prisma.TransactionClient,
    userId: string,
    entity: EntityName,
    rec: SyncRecord,
  ): Promise<void> {
    if (entity === "category") {
      const parentId = asNullableString(rec.parent_id);
      if (parentId && parentId === rec.id) {
        throw new Error("INVALID_REFERENCE:category.parent_id_self");
      }
      return;
    }

    if (entity === "budget") {
      const categoryId = asString(rec.category_id);
      const cat = await tx.category.findUnique({
        where: { userId_id: { userId, id: categoryId } },
        select: { id: true },
      });
      if (!cat) {
        throw new Error("FORBIDDEN_REFERENCE:budget.category_id");
      }
      return;
    }

    if (entity === "transaction") {
      const walletId = asString(rec.wallet_id);
      const wallet = await tx.wallet.findUnique({
        where: { userId_id: { userId, id: walletId } },
        select: { id: true },
      });
      if (!wallet) {
        throw new Error("FORBIDDEN_REFERENCE:transaction.wallet_id");
      }

      const toWalletId = asNullableString(rec.to_wallet_id);
      if (toWalletId) {
        const toWallet = await tx.wallet.findUnique({
          where: { userId_id: { userId, id: toWalletId } },
          select: { id: true },
        });
        if (!toWallet) {
          throw new Error("FORBIDDEN_REFERENCE:transaction.to_wallet_id");
        }
      }

      const categoryId = asNullableString(rec.category_id);
      if (categoryId) {
        const cat = await tx.category.findUnique({
          where: { userId_id: { userId, id: categoryId } },
          select: { id: true },
        });
        if (!cat) {
          throw new Error("FORBIDDEN_REFERENCE:transaction.category_id");
        }
      }
    }
  }

  async find(
    tx: Prisma.TransactionClient,
    entity: EntityName,
    userId: string,
    id: string,
  ): Promise<SyncRecord | null> {
    const key = { userId_id: { userId, id } };

    if (entity === "wallet") {
      const row = await tx.wallet.findUnique({ where: key });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        currency: row.currency.trim(),
        opening_balance_minor: Number(row.openingBalanceMinor),
        archived: row.archived,
        field_clock: toClock(row.fieldClock),
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
        deleted_at: toNullableIso(row.deletedAt),
      };
    }

    if (entity === "category") {
      const row = await tx.category.findUnique({ where: key });
      if (!row) return null;
      return {
        id: row.id,
        parent_id: row.parentId,
        name: row.name,
        type: row.type,
        icon: row.icon,
        color: row.color,
        field_clock: toClock(row.fieldClock),
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
        deleted_at: toNullableIso(row.deletedAt),
      };
    }

    if (entity === "budget") {
      const row = await tx.budget.findUnique({ where: key });
      if (!row) return null;
      return {
        id: row.id,
        category_id: row.categoryId,
        period: row.period,
        limit_minor: Number(row.limitMinor),
        field_clock: toClock(row.fieldClock),
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
        deleted_at: toNullableIso(row.deletedAt),
      };
    }

    const row = await tx.transaction.findUnique({ where: key });
    if (!row) return null;
    return {
      id: row.id,
      wallet_id: row.walletId,
      to_wallet_id: row.toWalletId,
      category_id: row.categoryId,
      type: row.type,
      amount_minor: Number(row.amountMinor),
      occurred_at: row.occurredAt.toISOString(),
      occurred_local_date: toLocalDate(row.occurredLocalDate),
      note: row.note,
      field_clock: toClock(row.fieldClock),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      deleted_at: toNullableIso(row.deletedAt),
    };
  }

  async findConflictingLiveBudget(
    tx: Prisma.TransactionClient,
    userId: string,
    categoryId: string,
    period: string,
    excludeId: string,
  ): Promise<SyncRecord | null> {
    const row = await tx.budget.findFirst({
      where: {
        userId,
        categoryId,
        period,
        deletedAt: null,
        id: { not: excludeId },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      category_id: row.categoryId,
      period: row.period,
      limit_minor: Number(row.limitMinor),
      field_clock: toClock(row.fieldClock),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      deleted_at: null,
    };
  }

  async upsert(
    tx: Prisma.TransactionClient,
    entity: EntityName,
    userId: string,
    rec: SyncRecord,
    serverVersion: number,
  ): Promise<void> {
    const key = { userId_id: { userId, id: rec.id } };
    const commonMeta = {
      fieldClock: rec.field_clock as Prisma.InputJsonValue,
      createdAt: new Date(rec.created_at),
      updatedAt: new Date(rec.updated_at),
      deletedAt: rec.deleted_at ? new Date(rec.deleted_at) : null,
      serverVersion: BigInt(serverVersion),
    };

    if (entity === "wallet") {
      const data = {
        name: asString(rec.name),
        currency: asString(rec.currency).trim(),
        openingBalanceMinor: BigInt(Number(rec.opening_balance_minor)),
        archived: Boolean(rec.archived),
        ...commonMeta,
      };
      await tx.wallet.upsert({
        where: key,
        create: { userId, id: rec.id, ...data },
        update: data,
      });
      return;
    }

    if (entity === "category") {
      const data = {
        parentId: asNullableString(rec.parent_id),
        name: asString(rec.name),
        type: asString(rec.type),
        icon: asNullableString(rec.icon),
        color: asNullableString(rec.color),
        ...commonMeta,
      };
      await tx.category.upsert({
        where: key,
        create: { userId, id: rec.id, ...data },
        update: data,
      });
      return;
    }

    if (entity === "budget") {
      const data = {
        categoryId: asString(rec.category_id),
        period: asString(rec.period),
        limitMinor: BigInt(Number(rec.limit_minor)),
        ...commonMeta,
      };
      await tx.budget.upsert({
        where: key,
        create: { userId, id: rec.id, ...data },
        update: data,
      });
      return;
    }

    const data = {
      walletId: asString(rec.wallet_id),
      toWalletId: asNullableString(rec.to_wallet_id),
      categoryId: asNullableString(rec.category_id),
      type: asString(rec.type),
      amountMinor: BigInt(Number(rec.amount_minor)),
      occurredAt: new Date(asString(rec.occurred_at)),
      occurredLocalDate: new Date(`${asString(rec.occurred_local_date)}T00:00:00.000Z`),
      note: asNullableString(rec.note),
      ...commonMeta,
    };
    await tx.transaction.upsert({
      where: key,
      create: { userId, id: rec.id, ...data },
      update: data,
    });
  }
}
