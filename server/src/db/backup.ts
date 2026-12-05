import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, serverRoot } from '../config.js';
import { createDatabase } from './client.js';

/**
 * 使用 SQLite 在线备份（VACUUM INTO）在不停服的情况下生成一致性快照。
 * 目标文件必须不存在，因此文件名带到毫秒的时间戳。
 */
export function backupDatabase(
  databasePath: string,
  outputDir: string = path.join(serverRoot, 'backups'),
): string {
  mkdirSync(outputDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(outputDir, `ai-box-${stamp}.db`);

  const connection = createDatabase(databasePath);
  try {
    connection.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    connection.close();
  }

  return target;
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const file = backupDatabase(config.databasePath);
  console.log(`备份完成：${file}`);
}
