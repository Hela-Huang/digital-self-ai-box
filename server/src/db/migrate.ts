import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { config, serverRoot } from '../config.js';
import { createDatabase } from './client.js';

export const migrationsFolder = path.join(serverRoot, 'drizzle');

/**
 * 应用 `server/drizzle` 下的迁移。Drizzle 会在库内维护 `__drizzle_migrations`，
 * 已应用的迁移不会重复执行，因此该函数可重复调用。
 */
export function runMigrations(databasePath: string): void {
  const connection = createDatabase(databasePath);
  try {
    migrate(connection.db, { migrationsFolder });
  } finally {
    connection.close();
  }
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runMigrations(config.databasePath);
  console.log(`迁移完成：${config.databasePath}`);
}
