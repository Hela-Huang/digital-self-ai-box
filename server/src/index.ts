import { buildApp } from './app.js';
import { config } from './config.js';
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { recoverPendingQuestions } from './jobs/recover.js';

async function main(): Promise<void> {
  // 启动顺序：迁移 → 任务恢复 → 监听
  runMigrations(config.databasePath);

  const connection = createDatabase(config.databasePath);
  const app = await buildApp({ connection });
  recoverPendingQuestions(connection.db, app.jobQueue);

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
