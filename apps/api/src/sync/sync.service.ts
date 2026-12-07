import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  assertClocksSane,
  mergeRecord,
  recordSchemas,
  type EntityName,
  type PullResponse,
  type PulledChange,
  type PushRequest,
  type PushResponse,
  type PushResultItem,
} from "sync-core";
import { PrismaService } from "../prisma/prisma.service";
import { EntityRepo, normalizeRawPulledRecord } from "./entity.repo";

const ENTITY_ORDER: Readonly<Record<EntityName, number>> = {
  wallet: 0,
  category: 1,
  budget: 2,
  transaction: 3,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class SyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: EntityRepo,
  ) {}

  async push(userId: string, req: PushRequest): Promise<PushResponse> {
    const orderedOps = req.ops
      .map((op, index) => ({ op, index }))
      .sort((a, b) => ENTITY_ORDER[a.op.entity] - ENTITY_ORDER[b.op.entity] || a.index - b.index);

    const results = new Array<PushResultItem>(req.ops.length);

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO user_sync_counters (user_id, last_version)
        VALUES (${userId}::uuid, 0)
        ON CONFLICT (user_id) DO NOTHING
      `;
      const counterRows = await tx.$queryRaw<{ last_version: bigint }[]>`
        SELECT last_version
        FROM user_sync_counters
        WHERE user_id = ${userId}::uuid
        FOR UPDATE
      `;
      let version = Number(counterRows[0]?.last_version ?? 0n);

      for (const { op, index } of orderedOps) {
        const done = await tx.processedOp.findUnique({
          where: { userId_opId: { userId, opId: op.opId } },
        });
        if (done) {
          results[index] = done.result as unknown as PushResultItem;
          continue;
        }

        let result: PushResultItem;
        try {
          const parsed = recordSchemas[op.entity].parse(op.payload);
          assertClocksSane(parsed);
          await this.repo.assertReferencesBelongToUser(tx, userId, op.entity, parsed);

          const local = await this.repo.find(tx, op.entity, userId, parsed.id);
          const merged = mergeRecord(op.entity, local, parsed);

          if (op.entity === "budget" && merged.deleted_at === null) {
            const conflict = await this.repo.findConflictingLiveBudget(
              tx,
              userId,
              String(merged.category_id),
              String(merged.period),
              merged.id,
            );
            if (conflict) {
              // Dùng mốc thời gian tất định từ 2 bản ghi để đa thiết bị hội tụ cùng updated_at/deleted_at (Giai đoạn 5).
              const conflictIso =
                merged.updated_at > conflict.updated_at ? merged.updated_at : conflict.updated_at;
              if (merged.id < conflict.id) {
                version += 1;
                await this.repo.upsert(
                  tx,
                  "budget",
                  userId,
                  { ...conflict, deleted_at: conflictIso, updated_at: conflictIso },
                  version,
                );
              } else {
                merged.deleted_at = conflictIso;
                merged.updated_at = conflictIso;
              }
            }
          }

          version += 1;
          await this.repo.upsert(tx, op.entity, userId, merged, version);
          result = { opId: op.opId, status: "applied", serverVersion: version };
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          result = { opId: op.opId, status: "rejected", reason };
        }

        await tx.processedOp.create({
          data: {
            userId,
            opId: op.opId,
            result: result as unknown as Prisma.InputJsonValue,
          },
        });
        results[index] = result;
      }

      await tx.$executeRaw`
        UPDATE user_sync_counters
        SET last_version = ${BigInt(version)}
        WHERE user_id = ${userId}::uuid
      `;

      if (UUID_REGEX.test(req.deviceId)) {
        await tx.device.updateMany({
          where: { userId, id: req.deviceId },
          data: { lastSeenAt: new Date() },
        });
      }
    });

    return { results };
  }

  async pull(
    userId: string,
    since: number,
    limit: number,
    deviceId?: string,
  ): Promise<PullResponse> {
    const fetchLimit = limit + 1;
    const rows = await this.prisma.$queryRaw<
      { entity: EntityName; record: Record<string, unknown>; server_version: bigint }[]
    >`
      SELECT * FROM (
        SELECT 'transaction' AS entity, to_jsonb(t) AS record, t.server_version
        FROM transactions t
        WHERE t.user_id = ${userId}::uuid AND t.server_version > ${BigInt(since)}
        UNION ALL
        SELECT 'wallet' AS entity, to_jsonb(w) AS record, w.server_version
        FROM wallets w
        WHERE w.user_id = ${userId}::uuid AND w.server_version > ${BigInt(since)}
        UNION ALL
        SELECT 'category' AS entity, to_jsonb(c) AS record, c.server_version
        FROM categories c
        WHERE c.user_id = ${userId}::uuid AND c.server_version > ${BigInt(since)}
        UNION ALL
        SELECT 'budget' AS entity, to_jsonb(b) AS record, b.server_version
        FROM budgets b
        WHERE b.user_id = ${userId}::uuid AND b.server_version > ${BigInt(since)}
      ) x
      ORDER BY server_version ASC
      LIMIT ${fetchLimit}
    `;

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const changes: PulledChange[] = page.map((row) => {
      const { user_id: _omit, ...rest } = row.record;
      return {
        entity: row.entity,
        record: normalizeRawPulledRecord(row.entity, rest, Number(row.server_version)),
      };
    });

    const nextCursor = page.length > 0 ? Number(page[page.length - 1]!.server_version) : since;

    if (deviceId && UUID_REGEX.test(deviceId) && page.length > 0) {
      await this.prisma.device.updateMany({
        where: { userId, id: deviceId },
        data: {
          lastPulledVersion: BigInt(nextCursor),
          lastSeenAt: new Date(),
        },
      });
    }

    return {
      changes,
      nextCursor,
      hasMore,
    };
  }
}
