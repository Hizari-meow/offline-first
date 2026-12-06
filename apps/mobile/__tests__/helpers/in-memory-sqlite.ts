import nodeSqlite from "./node-sqlite-loader.cjs";
import type { DbClient, DbExecutor, SqlParam } from "../../src/db/types";

interface NodeSqliteStatement {
  run(...params: SqlParam[]): unknown;
  get(...params: SqlParam[]): unknown;
  all(...params: SqlParam[]): unknown[];
}

interface NodeSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string) => NodeSqliteDatabase;
}

export function createInMemoryDb(): DbClient & { close(): void } {
  const { DatabaseSync } = nodeSqlite as NodeSqliteModule;
  const raw = new DatabaseSync(":memory:");
  let txDepth = 0;

  const execAdapter: DbExecutor = {
    async runAsync(source: string, ...params: SqlParam[]): Promise<unknown> {
      return raw.prepare(source).run(...params);
    },
    async getFirstAsync<T>(source: string, ...params: SqlParam[]): Promise<T | null> {
      const row = raw.prepare(source).get(...params) as T | undefined;
      return row ?? null;
    },
    async getAllAsync<T>(source: string, ...params: SqlParam[]): Promise<T[]> {
      return raw.prepare(source).all(...params) as T[];
    },
    async execAsync(source: string): Promise<void> {
      raw.exec(source);
    },
  };

  return {
    ...execAdapter,
    async withExclusiveTransactionAsync(task: (txn: DbExecutor) => Promise<void>): Promise<void> {
      if (txDepth > 0) {
        await task(execAdapter);
        return;
      }
      txDepth += 1;
      raw.exec("BEGIN IMMEDIATE");
      try {
        await task(execAdapter);
        raw.exec("COMMIT");
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    close(): void {
      raw.close();
    },
  };
}

export function createMemorySecureStore(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    async getItemAsync(key: string): Promise<string | null> {
      return map.get(key) ?? null;
    },
    async setItemAsync(key: string, value: string): Promise<void> {
      map.set(key, value);
    },
    async deleteItemAsync(key: string): Promise<void> {
      map.delete(key);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}
