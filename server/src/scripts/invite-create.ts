import { config } from '../config.js';
import { createDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createInvitationCodes } from '../services/invitations.js';

const MIN_COUNT = 1;
const MAX_COUNT = 100;

interface CliOptions {
  count: number;
  expiresAt: Date | null;
}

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

/** 纯日期按当天 23:59:59.999（UTC）截止；也可传入完整 ISO 时间 */
function parseExpiry(raw: string): Date {
  const value = raw.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T23:59:59.999Z` : value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`--expires 不是有效日期：${raw}`);
  }
  return date;
}

function parseArgs(argv: string[]): CliOptions {
  let count = 1;
  let expiresAt: Date | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;

    if (arg === '--count' || arg.startsWith('--count=')) {
      const { value, nextIndex } = takeValue(argv, index, '--count');
      index = nextIndex;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < MIN_COUNT || parsed > MAX_COUNT) {
        throw new Error(`--count 需为 ${MIN_COUNT}–${MAX_COUNT} 的整数，收到：${value}`);
      }
      count = parsed;
      continue;
    }

    if (arg === '--expires' || arg.startsWith('--expires=')) {
      const { value, nextIndex } = takeValue(argv, index, '--expires');
      index = nextIndex;
      expiresAt = parseExpiry(value);
      continue;
    }

    throw new Error(`未知参数：${arg}`);
  }

  return { count, expiresAt };
}

function main(): void {
  const { count, expiresAt } = parseArgs(process.argv.slice(2));

  runMigrations(config.databasePath);
  const connection = createDatabase(config.databasePath);
  try {
    const codes = createInvitationCodes(connection.db, { count, expiresAt });

    console.log(`已生成 ${codes.length} 个邀请码（数据库仅保存哈希，明文仅此一次输出）：`);
    codes.forEach((code, index) => {
      console.log(`${index + 1}. ${code}`);
    });
    console.log(expiresAt ? `有效期至：${expiresAt.toISOString()}` : '有效期：长期有效');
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
