import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import type { DbClient, SecureStoreAdapter } from "./types";

let cachedDb: SQLite.SQLiteDatabase | null = null;

export function getDb(): DbClient {
  if (!cachedDb) {
    cachedDb = SQLite.openDatabaseSync("expense.db");
  }
  return cachedDb as unknown as DbClient;
}

export function getSecureStore(): SecureStoreAdapter {
  return {
    getItemAsync: (key) => SecureStore.getItemAsync(key),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  };
}
