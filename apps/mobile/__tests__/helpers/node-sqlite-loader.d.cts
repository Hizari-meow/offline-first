export interface NodeSqliteStatementLike {
  run(...params: Array<string | number | null>): unknown;
  get(...params: Array<string | number | null>): unknown;
  all(...params: Array<string | number | null>): unknown[];
}

export interface NodeSqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatementLike;
  close(): void;
}

declare const nodeSqlite: {
  DatabaseSync: new (path: string) => NodeSqliteDatabaseLike;
};

export default nodeSqlite;
