import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

export interface DatabaseHealth {
  connected: boolean;
  latencyMs: number;
  error: string | null;
}

function roundLatency(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 数据库连通性检查。routes 层只调用本函数，不直接书写 SQL。
 * 连接不可用时返回 connected=false 与原因，由调用方决定 HTTP 状态码。
 */
export function checkDatabase(db: Database): DatabaseHealth {
  const startedAt = performance.now();

  try {
    db.get(sql`select 1 as ok`);
    return { connected: true, latencyMs: roundLatency(performance.now() - startedAt), error: null };
  } catch (cause) {
    return {
      connected: false,
      latencyMs: roundLatency(performance.now() - startedAt),
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}
