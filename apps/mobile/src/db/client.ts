import type { EntityName } from "sync-core";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { emitDbChanges } from "./events";
import { wrapSerializedDbClient } from "./serialize";
import type { DbClient, SecureStoreAdapter } from "./types";

const ENTITY_BY_TABLE: Readonly<Record<string, EntityName>> = {
  wallets: "wallet",
  categories: "category",
  transactions: "transaction",
  budgets: "budget",
};

const DB_INIT_PRAGMAS =
  "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;";

let cachedClient: DbClient | null = null;
let listenerSubscribed = false;

export function getDb(): DbClient {
  if (!cachedClient) {
    const rawDb = SQLite.openDatabaseSync("expense.db", { enableChangeListener: true });
    rawDb.execSync(DB_INIT_PRAGMAS);
    cachedClient = wrapSerializedDbClient(rawDb as unknown as DbClient);
    if (!listenerSubscribed) {
      listenerSubscribed = true;
      SQLite.addDatabaseChangeListener((event) => {
        const entity = ENTITY_BY_TABLE[event.tableName];
        if (entity) {
          emitDbChanges([entity]);
        }
      });
    }
  }
  return cachedClient;
}

export function getSecureStore(): SecureStoreAdapter {
  return {
    getItemAsync: (key) => SecureStore.getItemAsync(key),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
    deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
  };
}
