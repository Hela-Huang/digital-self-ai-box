import { z } from 'zod';
import { AppError, zodIssuesToFields } from './errors.js';

/**
 * 统一的入参校验入口：校验失败抛 AppError(VALIDATION_ERROR)，
 * details.fields 为「字段路径 → 提示」映射，供前端做字段级展示。
 */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }

  throw new AppError('VALIDATION_ERROR', '请求参数校验失败', {
    details: { fields: zodIssuesToFields(result.error) },
  });
}
