import { SCHEMA_V1, SCHEMA_V2 } from "./schema";
import type { DbClient } from "./types";

const MIGRATIONS: readonly string[] = [SCHEMA_V1, SCHEMA_V2];

export async function migrate(db: DbClient): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  let version = row?.user_version ?? 0;

  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    if (!sql) break;
    const nextVersion = version + 1;
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.execAsync(sql);
      await txn.execAsync(`PRAGMA user_version = ${nextVersion}`);
    });
    version = nextVersion;
  }
}
