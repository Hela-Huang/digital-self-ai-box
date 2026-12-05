/**
 * 管理端的状态标签与展示格式。
 * 标签样式复用用户端 `features/inbox/status` 的 TAG_CLASSES，不引入新的颜色体系。
 */
import type { AdminInvitationStatus, AdminUserRole, AdminUserStatus } from '../../api/admin';
import type { AnswerStatus } from '../../api/inbox';
import type { QuestionStatus } from '../../api/questions';
import type { StatusTag } from '../inbox/status';

export function roleTag(role: AdminUserRole): StatusTag {
  return role === 'admin' ? { label: '管理员', tone: 'accent' } : { label: '普通用户', tone: 'muted' };
}

export function userStatusTag(status: AdminUserStatus): StatusTag {
  return status === 'restricted'
    ? { label: '已限制', tone: 'danger' }
    : { label: '正常', tone: 'success' };
}

export function questionStatusTag(status: QuestionStatus): StatusTag {
  switch (status) {
    case 'pending':
      return { label: '排队中', tone: 'neutral' };
    case 'generating':
      return { label: '生成中', tone: 'neutral' };
    case 'awaiting_review':
      return { label: '待审核', tone: 'accent' };
    case 'published':
      return { label: '已发布', tone: 'success' };
    case 'rejected':
      return { label: '已拒绝', tone: 'muted' };
    case 'failed':
      return { label: '生成失败', tone: 'danger' };
    case 'deleted':
      return { label: '已删除', tone: 'danger' };
    default:
      return { label: status, tone: 'muted' };
  }
}

export function answerStatusTag(status: AnswerStatus): StatusTag {
  switch (status) {
    case 'generating':
      return { label: '生成中', tone: 'neutral' };
    case 'awaiting_review':
      return { label: '待审核', tone: 'accent' };
    case 'published':
      return { label: '已发布', tone: 'success' };
    case 'rejected':
      return { label: '已拒绝', tone: 'muted' };
    case 'deleted':
      return { label: '已删除', tone: 'danger' };
    default:
      return { label: status, tone: 'muted' };
  }
}

export function invitationStatusTag(status: AdminInvitationStatus): StatusTag {
  switch (status) {
    case 'available':
      return { label: '可用', tone: 'success' };
    case 'used':
      return { label: '已使用', tone: 'muted' };
    case 'disabled':
      return { label: '已停用', tone: 'warning' };
    default:
      return { label: status, tone: 'muted' };
  }
}

/** 操作日志里的动作名：后端存 `user.restrict` 这类标识符，界面给中文说明 */
const ACTION_LABELS: Record<string, string> = {
  'user.restrict': '限制账号',
  'user.activate': '恢复账号',
  'question.delete': '删除问题',
  'answer.delete': '删除回答',
  'invitation.create': '创建邀请码',
  'invitation.disable': '停用邀请码',
  'invitation.enable': '恢复邀请码',
  'admin.grant': '授予管理员',
  'answer.publish': '发布回答',
  'answer.edit_publish': '修改后发布',
  'answer.edit_draft': '保存回答草稿',
  'answer.reject': '拒绝回答',
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

const TARGET_TYPE_LABELS: Record<string, string> = {
  user: '用户',
  question: '问题',
  answer: '回答',
  invitation: '邀请码',
};

export function targetTypeLabel(targetType: string): string {
  return TARGET_TYPE_LABELS[targetType] ?? targetType;
}

/** 详情字段名中文化；未收录的键原样展示 */
const DETAIL_KEY_LABELS: Record<string, string> = {
  previous_status: '变更前状态',
  previous_role: '变更前角色',
  changed: '是否发生变更',
  count: '数量',
};

export function detailKeyLabel(key: string): string {
  return DETAIL_KEY_LABELS[key] ?? key;
}

export interface DetailEntry {
  key: string;
  label: string;
  value: string;
}

/**
 * 把 `detail`（JSON 字符串）解析成键值列表，便于阅读；
 * 解析失败或不是对象时返回 null，由界面原样展示原文。
 */
export function parseDetail(detail: string | null): DetailEntry[] | null {
  if (detail === null || detail.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    return null;
  }
  return entries.map(([key, value]) => ({
    key,
    label: detailKeyLabel(key),
    value: typeof value === 'string' ? value : JSON.stringify(value),
  }));
}

/** 内容摘要：表格里只展示前若干字，完整内容用 title 提示 */
export function excerpt(text: string | null, maxLength = 60): string {
  const value = (text ?? '').trim();
  if (value.length === 0) {
    return '—';
  }
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

/** 用户展示名：昵称为空时回落到账号 */
export function briefName(brief: { username: string; nickname: string } | null): string {
  if (!brief) {
    return '—';
  }
  return brief.nickname.trim() || brief.username;
}
