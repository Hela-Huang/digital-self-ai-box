import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/client.js';
import {
  answers,
  conversations,
  invitationCodes,
  messages,
  operationLogs,
  personas,
  questions,
  requestDedup,
  users,
} from '../src/db/schema.js';
import { createTempDatabase, type TempDatabase } from './helpers.js';

let temp: TempDatabase;
let db: Database;

beforeEach(() => {
  temp = createTempDatabase();
  db = temp.connection.db;
});

afterEach(() => {
  temp.cleanup();
});

function seedUser(id: string, username: string): void {
  db.insert(users)
    .values({ id, username, passwordHash: 'hash', nickname: username })
    .run();
}

function seedQuestion(id: string, ownerId: string, askerId: string): void {
  db.insert(questions)
    .values({ id, ownerUserId: ownerId, askerUserId: askerId, content: '问题内容' })
    .run();
}

describe('连接层', () => {
  it('开启外键与 WAL', () => {
    const foreignKeys = db.get(sql`pragma foreign_keys`) as { foreign_keys: number };
    const journalMode = db.get(sql`pragma journal_mode`) as { journal_mode: string };

    expect(foreignKeys.foreign_keys).toBe(1);
    expect(journalMode.journal_mode).toBe('wal');
  });
});

describe('唯一约束', () => {
  it('users.username 唯一', () => {
    seedUser('usr_1', 'alice');
    expect(() => seedUser('usr_2', 'alice')).toThrow(/constraint/i);
  });

  it('personas.owner_user_id 唯一', () => {
    seedUser('usr_1', 'alice');
    db.insert(personas).values({ id: 'per_1', ownerUserId: 'usr_1' }).run();
    expect(() =>
      db.insert(personas).values({ id: 'per_2', ownerUserId: 'usr_1' }).run(),
    ).toThrow(/constraint/i);
  });

  it('answers.question_id 唯一', () => {
    seedUser('usr_1', 'alice');
    seedUser('usr_2', 'bob');
    seedQuestion('qst_1', 'usr_1', 'usr_2');
    db.insert(answers).values({ id: 'ans_1', questionId: 'qst_1', ownerUserId: 'usr_1' }).run();
    expect(() =>
      db.insert(answers).values({ id: 'ans_2', questionId: 'qst_1', ownerUserId: 'usr_1' }).run(),
    ).toThrow(/constraint/i);
  });

  it('questions.idempotency_key 唯一', () => {
    seedUser('usr_1', 'alice');
    seedUser('usr_2', 'bob');
    db.insert(questions)
      .values({
        id: 'qst_1',
        ownerUserId: 'usr_1',
        askerUserId: 'usr_2',
        content: '问题',
        idempotencyKey: 'idem_1',
      })
      .run();
    expect(() =>
      db
        .insert(questions)
        .values({
          id: 'qst_2',
          ownerUserId: 'usr_1',
          askerUserId: 'usr_2',
          content: '问题',
          idempotencyKey: 'idem_1',
        })
        .run(),
    ).toThrow(/constraint/i);
  });

  it('invitation_codes.code_hash 唯一', () => {
    db.insert(invitationCodes).values({ id: 'inv_1', codeHash: 'hash_1' }).run();
    expect(() =>
      db.insert(invitationCodes).values({ id: 'inv_2', codeHash: 'hash_1' }).run(),
    ).toThrow(/constraint/i);
  });

  it('request_dedup.request_id 唯一', () => {
    db.insert(requestDedup)
      .values({ requestId: 'req_1', scene: 'a1', responseSnapshot: '{}' })
      .run();
    expect(() =>
      db
        .insert(requestDedup)
        .values({ requestId: 'req_1', scene: 'a1', responseSnapshot: '{}' })
        .run(),
    ).toThrow(/constraint/i);
  });
});

describe('状态字段默认值', () => {
  it('users 默认 role=user、status=active', () => {
    seedUser('usr_1', 'alice');
    const user = db.select().from(users).where(eq(users.id, 'usr_1')).get();

    expect(user?.role).toBe('user');
    expect(user?.status).toBe('active');
    expect(user?.createdAt).toBeInstanceOf(Date);
  });

  it('invitation_codes 默认 status=available', () => {
    db.insert(invitationCodes).values({ id: 'inv_1', codeHash: 'hash_1' }).run();
    const code = db.select().from(invitationCodes).get();

    expect(code?.status).toBe('available');
    expect(code?.usedBy).toBeNull();
    expect(code?.expiresAt).toBeNull();
  });

  it('personas 默认 status=active', () => {
    seedUser('usr_1', 'alice');
    db.insert(personas).values({ id: 'per_1', ownerUserId: 'usr_1' }).run();
    const persona = db.select().from(personas).get();

    expect(persona?.status).toBe('active');
  });

  it('messages 默认 status=pending', () => {
    seedUser('usr_1', 'alice');
    db.insert(conversations).values({ id: 'cnv_1', ownerUserId: 'usr_1' }).run();
    db.insert(messages)
      .values({ id: 'msg_1', conversationId: 'cnv_1', senderType: 'user', content: '你好' })
      .run();
    const message = db.select().from(messages).get();

    expect(message?.status).toBe('pending');
    expect(message?.replyToMessageId).toBeNull();
    expect(message?.scene).toBeNull();
  });

  it('questions 默认 status=pending、is_anonymous=false', () => {
    seedUser('usr_1', 'alice');
    seedUser('usr_2', 'bob');
    seedQuestion('qst_1', 'usr_1', 'usr_2');
    const question = db.select().from(questions).get();

    expect(question?.status).toBe('pending');
    expect(question?.isAnonymous).toBe(false);
    expect(question?.idempotencyKey).toBeNull();
  });

  it('answers 默认 status=generating，AI 原文与发布内容分离', () => {
    seedUser('usr_1', 'alice');
    seedUser('usr_2', 'bob');
    seedQuestion('qst_1', 'usr_1', 'usr_2');
    db.insert(answers).values({ id: 'ans_1', questionId: 'qst_1', ownerUserId: 'usr_1' }).run();
    const answer = db.select().from(answers).get();

    expect(answer?.status).toBe('generating');
    expect(answer?.aiContent).toBeNull();
    expect(answer?.finalContent).toBeNull();
    expect(answer?.publishedAt).toBeNull();
  });

  it('非法状态值被 CHECK 约束拒绝', () => {
    expect(() =>
      db.insert(users)
        .values({
          id: 'usr_1',
          username: 'alice',
          passwordHash: 'hash',
          nickname: 'alice',
          role: 'superuser' as 'user',
        })
        .run(),
    ).toThrow(/constraint/i);
  });
});

describe('外键与级联', () => {
  it('引用不存在的用户时被拒绝', () => {
    expect(() =>
      db.insert(conversations).values({ id: 'cnv_1', ownerUserId: 'usr_missing' }).run(),
    ).toThrow(/constraint/i);
  });

  it('删除用户级联删除分身、会话、消息、问题与回答', () => {
    seedUser('usr_1', 'alice');
    seedUser('usr_2', 'bob');
    db.insert(personas).values({ id: 'per_1', ownerUserId: 'usr_1' }).run();
    db.insert(conversations).values({ id: 'cnv_1', ownerUserId: 'usr_1' }).run();
    db.insert(messages)
      .values({ id: 'msg_1', conversationId: 'cnv_1', senderType: 'user', content: '你好' })
      .run();
    seedQuestion('qst_1', 'usr_1', 'usr_2');
    db.insert(answers).values({ id: 'ans_1', questionId: 'qst_1', ownerUserId: 'usr_1' }).run();

    db.delete(users).where(eq(users.id, 'usr_1')).run();

    expect(db.select().from(personas).all()).toHaveLength(0);
    expect(db.select().from(conversations).all()).toHaveLength(0);
    expect(db.select().from(messages).all()).toHaveLength(0);
    expect(db.select().from(questions).all()).toHaveLength(0);
    expect(db.select().from(answers).all()).toHaveLength(0);
    // 提问者仍然存在，其提问记录随箱主删除而级联清理
    expect(db.select().from(users).all()).toHaveLength(1);
  });

  it('删除原消息后，纠正消息的 reply_to_message_id 置空而不删除', () => {
    seedUser('usr_1', 'alice');
    db.insert(conversations).values({ id: 'cnv_1', ownerUserId: 'usr_1' }).run();
    db.insert(messages)
      .values({
        id: 'msg_1',
        conversationId: 'cnv_1',
        senderType: 'assistant',
        content: '原回答',
      })
      .run();
    db.insert(messages)
      .values({
        id: 'msg_2',
        conversationId: 'cnv_1',
        senderType: 'assistant',
        content: '纠正后的回答',
        replyToMessageId: 'msg_1',
      })
      .run();

    db.delete(messages).where(eq(messages.id, 'msg_1')).run();

    const reply = db.select().from(messages).where(eq(messages.id, 'msg_2')).get();
    expect(reply?.content).toBe('纠正后的回答');
    expect(reply?.replyToMessageId).toBeNull();
  });

  it('删除用户后邀请码与操作日志保留，关联字段置空', () => {
    seedUser('usr_1', 'admin');
    db.insert(invitationCodes)
      .values({ id: 'inv_1', codeHash: 'hash_1', usedBy: 'usr_1', createdBy: 'usr_1' })
      .run();
    db.insert(operationLogs)
      .values({
        id: 'log_1',
        operatorId: 'usr_1',
        action: 'user.restrict',
        targetType: 'user',
        targetId: 'usr_2',
      })
      .run();

    db.delete(users).where(eq(users.id, 'usr_1')).run();

    const code = db.select().from(invitationCodes).get();
    const log = db.select().from(operationLogs).get();
    expect(code?.usedBy).toBeNull();
    expect(code?.createdBy).toBeNull();
    expect(log?.operatorId).toBeNull();
    expect(log?.action).toBe('user.restrict');
  });
});

describe('spec 要求的索引', () => {
  it('存在 username 唯一、questions(owner_user_id,status)、answers(question_id) 唯一、messages(conversation_id,created_at)、questions(idempotency_key) 唯一', () => {
    const rows = db.all(sql`select name from sqlite_master where type = 'index'`) as {
      name: string;
    }[];
    const names = rows.map((row) => row.name);

    expect(names).toEqual(
      expect.arrayContaining([
        'users_username_unique',
        'questions_owner_user_id_status_idx',
        'answers_question_id_unique',
        'messages_conversation_id_created_at_idx',
        'questions_idempotency_key_unique',
      ]),
    );
  });
});
