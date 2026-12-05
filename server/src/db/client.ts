import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type Database = BetterSQLite3Database<typeof schema>;

/**
 * 连接句柄：上层业务只依赖 `db`（Drizzle 实例）与 `exec`，
 * 不直接接触 better-sqlite3，若将来换驱动只需改本文件。
 */
export interface DatabaseConnection {
  readonly driver: 'better-sqlite3';
  readonly db: Database;
  exec(sql: string): void;
  close(): void;
}

export function createDatabase(databasePath: string): DatabaseConnection {
  if (databasePath !== ':memory:') {
    mkdirSync(path.dirname(databasePath), { recursive: true });
  }

  const sqlite = new Database(databasePath);
  // WAL：读写并发与在线备份前提；外键：级联与引用完整性
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  const db = drizzle(sqlite, { schema });

  return {
    driver: 'better-sqlite3',
    db,
    exec: (sql: string) => sqlite.exec(sql),
    close: () => sqlite.close(),
  };
}
