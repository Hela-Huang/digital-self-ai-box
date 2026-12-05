import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { users } from '../src/db/schema.js';

function withTempFile<T>(run: (file: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-box-migrate-'));
  try {
    return run(path.join(dir, 'test.db'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function tableNames(file: string): string[] {
  const connection = createDatabase(file);
  try {
    const rows = connection.db.all(
      sql`select name from sqlite_master where type = 'table' order by name`,
    ) as { name: string }[];
    return rows.map((row) => row.name);
  } finally {
    connection.close();
  }
}

function appliedMigrationCount(file: string): number {
  const connection = createDatabase(file);
  try {
    const row = connection.db.get(sql`select count(*) as total from __drizzle_migrations`) as {
      total: number;
    };
    return row.total;
  } finally {
    connection.close();
  }
}

describe('数据库迁移', () => {
  it('在全新库上创建 spec 第四节全部表', () => {
    withTempFile((file) => {
      runMigrations(file);

      expect(tableNames(file)).toEqual(
        expect.arrayContaining([
          'users',
          'invitation_codes',
          'personas',
          'conversations',
          'messages',
          'questions',
          'answers',
          'operation_logs',
          'request_dedup',
        ]),
      );
    });
  });

  it('可重复执行且幂等', () => {
    withTempFile((file) => {
      runMigrations(file);
      const firstTables = tableNames(file);
      const firstCount = appliedMigrationCount(file);

      expect(() => runMigrations(file)).not.toThrow();
      expect(() => runMigrations(file)).not.toThrow();

      expect(tableNames(file)).toEqual(firstTables);
      expect(appliedMigrationCount(file)).toBe(firstCount);
      expect(firstCount).toBeGreaterThan(0);
    });
  });

  it('重复执行不丢失已有数据', () => {
    withTempFile((file) => {
      runMigrations(file);

      const connection = createDatabase(file);
      connection.db
        .insert(users)
        .values({ id: 'usr_1', username: 'alice', passwordHash: 'hash', nickname: 'alice' })
        .run();
      connection.close();

      runMigrations(file);

      const reopened = createDatabase(file);
      try {
        const user = reopened.db.select().from(users).where(eq(users.id, 'usr_1')).get();
        expect(user?.username).toBe('alice');
      } finally {
        reopened.close();
      }
    });
  });
});
