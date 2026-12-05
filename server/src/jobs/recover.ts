import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { questions } from '../db/schema.js';
import type { JobQueue } from './queue.js';

/**
 * 启动恢复：进程中断遗留的 generating 记录先归一为 pending，
 * 再把全部 pending 记录重新入队，保证不留永久中间态。
 * 返回重新入队的任务数。
 */
export function recoverPendingQuestions(db: Database, queue: JobQueue): number {
  db.update(questions)
    .set({ status: 'pending', updatedAt: new Date() })
    .where(eq(questions.status, 'generating'))
    .run();

  const rows = db.select({ id: questions.id }).from(questions).where(eq(questions.status, 'pending')).all();
  for (const row of rows) {
    queue.enqueue(row.id);
  }
  return rows.length;
}
