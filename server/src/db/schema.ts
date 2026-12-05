import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * 状态枚举取值集中在此，供 schema 的 CHECK 约束与上层业务共用。
 * questions / answers / invitation_codes 的取值来自 spec 第四节；
 * users / personas / messages 的取值 spec 未逐一列举，按 V1 业务语义取最小集合。
 */
export const USER_ROLES = ['user', 'admin'] as const;
export const USER_STATUSES = ['active', 'restricted'] as const;
export const INVITATION_STATUSES = ['available', 'used', 'disabled'] as const;
export const PERSONA_STATUSES = ['active', 'disabled'] as const;
export const MESSAGE_SENDER_TYPES = ['user', 'assistant'] as const;
export const MESSAGE_STATUSES = ['pending', 'generating', 'success', 'failed'] as const;
export const QUESTION_STATUSES = [
  'pending',
  'generating',
  'awaiting_review',
  'published',
  'rejected',
  'failed',
  'deleted',
] as const;
export const ANSWER_STATUSES = ['generating', 'awaiting_review', 'published', 'rejected', 'deleted'] as const;

export type UserRole = (typeof USER_ROLES)[number];
export type UserStatus = (typeof USER_STATUSES)[number];
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
export type PersonaStatus = (typeof PERSONA_STATUSES)[number];
export type MessageSenderType = (typeof MESSAGE_SENDER_TYPES)[number];
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

const now = sql`(unixepoch() * 1000)`;

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    nickname: text('nickname').notNull(),
    avatar: text('avatar'),
    bio: text('bio'),
    role: text('role', { enum: ['user', 'admin'] }).notNull().default('user'),
    status: text('status', { enum: ['active', 'restricted'] }).notNull().default('active'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    uniqueIndex('users_username_unique').on(t.username),
    check('users_role_check', sql`role in ('user', 'admin')`),
    check('users_status_check', sql`status in ('active', 'restricted')`),
  ],
);

export const invitationCodes = sqliteTable(
  'invitation_codes',
  {
    id: text('id').primaryKey(),
    codeHash: text('code_hash').notNull(),
    status: text('status', { enum: ['available', 'used', 'disabled'] }).notNull().default('available'),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    usedBy: text('used_by').references(() => users.id, { onDelete: 'set null' }),
    usedAt: integer('used_at', { mode: 'timestamp_ms' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    uniqueIndex('invitation_codes_code_hash_unique').on(t.codeHash),
    check('invitation_codes_status_check', sql`status in ('available', 'used', 'disabled')`),
  ],
);

export const personas = sqliteTable(
  'personas',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    uniqueIndex('personas_owner_user_id_unique').on(t.ownerUserId),
    check('personas_status_check', sql`status in ('active', 'disabled')`),
  ],
);

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  ownerUserId: text('owner_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text('title'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(now),
});

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderType: text('sender_type', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    // 场景标识（A1–A5 / persona_chat 等），取值在阶段 2 对齐《算法接口需求说明书》后收敛
    scene: text('scene'),
    status: text('status', { enum: ['pending', 'generating', 'success', 'failed'] })
      .notNull()
      .default('pending'),
    replyToMessageId: text('reply_to_message_id').references((): AnySQLiteColumn => messages.id, {
      onDelete: 'set null',
    }),
    requestId: text('request_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    index('messages_conversation_id_created_at_idx').on(t.conversationId, t.createdAt),
    check('messages_sender_type_check', sql`sender_type in ('user', 'assistant')`),
    check('messages_status_check', sql`status in ('pending', 'generating', 'success', 'failed')`),
  ],
);

export const questions = sqliteTable(
  'questions',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    askerUserId: text('asker_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    isAnonymous: integer('is_anonymous', { mode: 'boolean' }).notNull().default(false),
    status: text('status', {
      enum: [
        'pending',
        'generating',
        'awaiting_review',
        'published',
        'rejected',
        'failed',
        'deleted',
      ],
    })
      .notNull()
      .default('pending'),
    idempotencyKey: text('idempotency_key'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    index('questions_owner_user_id_status_idx').on(t.ownerUserId, t.status),
    uniqueIndex('questions_idempotency_key_unique').on(t.idempotencyKey),
    check(
      'questions_status_check',
      sql`status in ('pending', 'generating', 'awaiting_review', 'published', 'rejected', 'failed', 'deleted')`,
    ),
  ],
);

export const answers = sqliteTable(
  'answers',
  {
    id: text('id').primaryKey(),
    questionId: text('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // AI 原始回答，生成完成后写入，审核编辑不覆盖
    aiContent: text('ai_content'),
    // 箱主确认后的最终发布内容
    finalContent: text('final_content'),
    status: text('status', {
      enum: ['generating', 'awaiting_review', 'published', 'rejected', 'deleted'],
    })
      .notNull()
      .default('generating'),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [
    uniqueIndex('answers_question_id_unique').on(t.questionId),
    check(
      'answers_status_check',
      sql`status in ('generating', 'awaiting_review', 'published', 'rejected', 'deleted')`,
    ),
  ],
);

export const operationLogs = sqliteTable('operation_logs', {
  id: text('id').primaryKey(),
  operatorId: text('operator_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  detail: text('detail'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
});

export const requestDedup = sqliteTable('request_dedup', {
  requestId: text('request_id').primaryKey(),
  scene: text('scene').notNull(),
  responseSnapshot: text('response_snapshot').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type InvitationCode = typeof invitationCodes.$inferSelect;
export type Persona = typeof personas.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type Answer = typeof answers.$inferSelect;
export type OperationLog = typeof operationLogs.$inferSelect;
export type RequestDedup = typeof requestDedup.$inferSelect;
