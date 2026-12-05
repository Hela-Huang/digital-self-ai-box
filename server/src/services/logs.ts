import type { Database } from '../db/client.js';
import { operationLogs } from '../db/schema.js';
import { newId } from '../lib/ids.js';

/**
 * 操作日志统一写入入口：箱主审核与运营管理都经由这里留痕，
 * 保证 action / target_type / detail 的落库格式一致。
 */

/** 事务内可用的写入句柄（`db.transaction` 回调参数） */
export type LogTx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface OperationLogInput {
  /** 操作人；系统或 CLI 引导操作可为空 */
  operatorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  /** 补充信息，以 JSON 字符串落库 */
  detail?: Record<string, unknown> | null;
}

export function writeOperationLog(tx: LogTx, input: OperationLogInput): void {
  tx.insert(operationLogs)
    .values({
      id: newId('log'),
      operatorId: input.operatorId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      detail: input.detail === undefined || input.detail === null ? null : JSON.stringify(input.detail),
      createdAt: new Date(),
    })
    .run();
}
