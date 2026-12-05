import { config } from '../config.js';
import { createDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { grantAdminRole } from '../services/admin.js';

/**
 * 管理员引导 CLI：`npm run admin:grant -- --username <username>`
 * 把指定用户提升为 admin（幂等，重复执行不报错），并写一条 admin.grant 操作日志。
 */

function takeValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const arg = argv[index] as string;
  if (arg.startsWith(`${flag}=`)) {
    return { value: arg.slice(flag.length + 1), nextIndex: index };
  }

  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} 缺少参数值`);
  }
  return { value, nextIndex: index + 1 };
}

function parseArgs(argv: string[]): { username: string } {
  let username: string | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;

    if (arg === '--username' || arg.startsWith('--username=')) {
      const { value, nextIndex } = takeValue(argv, index, '--username');
      index = nextIndex;
      username = value.trim();
      continue;
    }

    throw new Error(`未知参数：${arg}`);
  }

  if (username === null || username.length === 0) {
    throw new Error('用法：npm run admin:grant -- --username <username>');
  }

  return { username };
}

function main(): void {
  const { username } = parseArgs(process.argv.slice(2));

  runMigrations(config.databasePath);
  const connection = createDatabase(config.databasePath);
  try {
    const result = grantAdminRole(connection.db, username);

    if (result.changed) {
      console.log(`已将 ${result.user.username} 提升为管理员。`);
    } else {
      console.log(`${result.user.username} 已经是管理员，本次未做变更（幂等）。`);
    }
  } finally {
    connection.close();
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
