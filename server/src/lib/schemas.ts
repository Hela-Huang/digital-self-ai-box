import { z } from 'zod';

/**
 * 账号与资料的校验规则。规则本身是前后端共享的契约（前端在注册表单实时校验），
 * 后端为最终裁决方，任何不合规输入都返回 VALIDATION_ERROR 与字段级 details。
 */

export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const NICKNAME_MAX_LENGTH = 30;
export const BIO_MAX_LENGTH = 300;

export const usernameSchema = z
  .string()
  .regex(USERNAME_PATTERN, '用户名需为 3-20 位小写字母、数字或下划线');

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, '密码至少 8 位')
  .refine(
    (value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value),
    '密码必须同时包含字母与数字',
  );

export const nicknameSchema = z
  .string()
  .min(1, '昵称不能为空')
  .max(NICKNAME_MAX_LENGTH, `昵称最多 ${NICKNAME_MAX_LENGTH} 字`);

export const bioSchema = z
  .string()
  .max(BIO_MAX_LENGTH, `简介最多 ${BIO_MAX_LENGTH} 字`);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 头像：空串表示清空，非空时必须是 http(s) 链接 */
export const avatarSchema = z
  .string()
  .max(500, '头像地址过长')
  .refine((value) => value === '' || isHttpUrl(value), '头像需为 http(s) 链接');

export const registerSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  invite_code: z.string().min(1, '请输入邀请码'),
  nickname: nicknameSchema.optional(),
});

/** 登录只校验非空，不复用密码强度规则，避免把凭证错误暴露成校验错误 */
export const loginSchema = z.object({
  username: z.string().min(1, '请输入用户名'),
  password: z.string().min(1, '请输入密码'),
});

export const updateProfileSchema = z.object({
  nickname: nicknameSchema.optional(),
  avatar: avatarSchema.nullable().optional(),
  bio: bioSchema.nullable().optional(),
});

export type RegisterInput = z.output<typeof registerSchema>;
export type LoginInput = z.output<typeof loginSchema>;
export type UpdateProfileInput = z.output<typeof updateProfileSchema>;

/**
 * 分身培养会话的入参规则。消息与纠正内容先去首尾空白再判长度，
 * 空白输入一律返回 VALIDATION_ERROR。
 */
export const PERSONA_MESSAGE_MAX_LENGTH = 2000;
export const PERSONA_CORRECTION_MAX_LENGTH = 1000;

const sessionIdSchema = z.string().min(1, '会话 ID 不能为空');

export const personaMessageSchema = z
  .string()
  .trim()
  .min(1, '消息不能为空')
  .max(PERSONA_MESSAGE_MAX_LENGTH, `消息最多 ${PERSONA_MESSAGE_MAX_LENGTH} 字`);

export const personaCorrectionSchema = z
  .string()
  .trim()
  .min(1, '纠正内容不能为空')
  .max(PERSONA_CORRECTION_MAX_LENGTH, `纠正内容最多 ${PERSONA_CORRECTION_MAX_LENGTH} 字`);

export const chatSchema = z.object({
  session_id: sessionIdSchema.optional(),
  message: personaMessageSchema,
});

export const correctionSchema = z.object({
  session_id: sessionIdSchema.optional(),
  message_id: z.string().min(1, '消息 ID 不能为空'),
  correction: personaCorrectionSchema,
});

export const guideSchema = z.object({
  session_id: sessionIdSchema.optional(),
});

export const sessionParamsSchema = z.object({
  id: z.string().min(1, '会话 ID 不能为空'),
});

export const messageParamsSchema = z.object({
  id: z.string().min(1, '消息 ID 不能为空'),
});

/** 无入参接口的请求体：允许空体与任意附加字段 */
export const emptyBodySchema = z.object({});

export type ChatInput = z.output<typeof chatSchema>;
export type CorrectionInput = z.output<typeof correctionSchema>;
export type GuideInput = z.output<typeof guideSchema>;

/**
 * 提问箱入参规则。问题内容先去首尾空白再判长度，
 * 空白输入一律返回 VALIDATION_ERROR。
 */
export const QUESTION_CONTENT_MAX_LENGTH = 500;

export const questionContentSchema = z
  .string()
  .trim()
  .min(1, '问题不能为空')
  .max(QUESTION_CONTENT_MAX_LENGTH, `问题最多 ${QUESTION_CONTENT_MAX_LENGTH} 字`);

export const createQuestionSchema = z.object({
  owner_username: z.string().trim().min(1, '目标用户名不能为空'),
  content: questionContentSchema,
  is_anonymous: z.boolean().optional(),
});

export const questionParamsSchema = z.object({
  id: z.string().min(1, '问题 ID 不能为空'),
});

/**
 * 审核入参规则。回答内容先去首尾空白再判长度，空白输入一律返回 VALIDATION_ERROR。
 * publish 缺省为 true，即「修改后发布」；显式传 false 表示仅保存草稿。
 */
export const ANSWER_CONTENT_MAX_LENGTH = 2000;

export const answerContentSchema = z
  .string()
  .trim()
  .min(1, '回答内容不能为空')
  .max(ANSWER_CONTENT_MAX_LENGTH, `回答内容最多 ${ANSWER_CONTENT_MAX_LENGTH} 字`);

export const updateAnswerSchema = z.object({
  content: answerContentSchema,
  publish: z.boolean().optional().default(true),
});

/** Idempotency-Key 请求头：仅在传入时校验，空白或超长一律拒绝 */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1, '幂等键不能为空')
  .max(200, '幂等键最多 200 字');

export const publicUsernameParamsSchema = z.object({
  username: z.string().min(1, '用户名不能为空'),
});

export const PUBLIC_ANSWERS_PAGE_SIZE_DEFAULT = 10;
export const PUBLIC_ANSWERS_PAGE_SIZE_MAX = 50;

export const publicAnswersQuerySchema = z.object({
  page: z.coerce.number().int().min(1, '页码必须为正整数').default(1),
  page_size: z.coerce
    .number()
    .int()
    .min(1, '每页数量必须在 1-50 之间')
    .max(PUBLIC_ANSWERS_PAGE_SIZE_MAX, `每页数量必须在 1-${PUBLIC_ANSWERS_PAGE_SIZE_MAX} 之间`)
    .default(PUBLIC_ANSWERS_PAGE_SIZE_DEFAULT),
});

export type CreateQuestionInput = z.output<typeof createQuestionSchema>;
export type UpdateAnswerInput = z.output<typeof updateAnswerSchema>;
export type PublicAnswersQuery = z.output<typeof publicAnswersQuerySchema>;

/**
 * 运营后台入参规则。分页参数在五类列表接口上完全一致：
 * page 默认 1，page_size 默认 20 且限定在 1–100，越界一律 VALIDATION_ERROR。
 */
export const ADMIN_PAGE_SIZE_DEFAULT = 20;
export const ADMIN_PAGE_SIZE_MAX = 100;
export const ADMIN_SEARCH_MAX_LENGTH = 100;

const adminPageSchema = z.object({
  page: z.coerce.number().int().min(1, '页码必须为正整数').default(1),
  page_size: z.coerce
    .number()
    .int()
    .min(1, `每页数量必须在 1-${ADMIN_PAGE_SIZE_MAX} 之间`)
    .max(ADMIN_PAGE_SIZE_MAX, `每页数量必须在 1-${ADMIN_PAGE_SIZE_MAX} 之间`)
    .default(ADMIN_PAGE_SIZE_DEFAULT),
});

/** 仅分页的列表查询（邀请码 / 操作日志） */
export const adminPageQuerySchema = adminPageSchema;

/** 带模糊搜索的列表查询（用户 / 问题 / 回答） */
export const adminListQuerySchema = adminPageSchema.extend({
  q: z.string().trim().max(ADMIN_SEARCH_MAX_LENGTH, `搜索词最多 ${ADMIN_SEARCH_MAX_LENGTH} 字`).optional(),
});

export const adminIdParamsSchema = z.object({
  id: z.string().min(1, 'ID 不能为空'),
});

export const adminUserStatusSchema = z.object({
  status: z.enum(['active', 'restricted']),
});

export const adminInvitationStatusSchema = z.object({
  status: z.enum(['available', 'disabled']),
});

export const ADMIN_INVITATION_COUNT_MAX = 100;

export const createAdminInvitationsSchema = z.object({
  count: z
    .number()
    .int()
    .min(1, `数量必须在 1-${ADMIN_INVITATION_COUNT_MAX} 之间`)
    .max(ADMIN_INVITATION_COUNT_MAX, `数量必须在 1-${ADMIN_INVITATION_COUNT_MAX} 之间`)
    .default(1),
  expires_at: z
    .string()
    .trim()
    .min(1, 'expires_at 不能为空')
    .refine((value) => !Number.isNaN(Date.parse(value)), 'expires_at 需为 ISO 日期')
    .nullable()
    .optional(),
});

export type AdminListQuery = z.output<typeof adminListQuerySchema>;
export type AdminPageQuery = z.output<typeof adminPageSchema>;
export type AdminUserStatusInput = z.output<typeof adminUserStatusSchema>;
export type AdminInvitationStatusInput = z.output<typeof adminInvitationStatusSchema>;
export type CreateAdminInvitationsInput = z.output<typeof createAdminInvitationsSchema>;
