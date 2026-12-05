/**
 * 算法适配层的统一契约（对齐《AI-Box 算法接口需求说明书》A1–A5）。
 * 业务层只构造 `AiRequest` 并消费 `AiResponse`，不感知算法服务的具体协议。
 */

/** A1–A5 场景标识，同时写入 `messages.scene` */
export const AI_SCENE = {
  /** A1 用户主动提问 */
  PERSONA_QUESTION: 'persona_question',
  /** A2 用户纠正 */
  PERSONA_CORRECTION: 'persona_correction',
  /** A3 自由聊天 */
  PERSONA_CHAT: 'persona_chat',
  /** A4 他人提问（箱主分身回答） */
  INBOX_QUESTION: 'inbox_question',
  /** A5 AI 主动引导 */
  PERSONA_GUIDE: 'persona_guide',
} as const;

export type AiScene = (typeof AI_SCENE)[keyof typeof AI_SCENE];

export const AI_SCENES = Object.values(AI_SCENE) as readonly AiScene[];

/** 上下文元素：只保留角色与内容，不携带内部 ID */
export interface AiContextMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface AiRequestBase {
  request_id: string;
  /** 箱主用户 ID。A4 场景恒为箱主，与提问者无关 */
  owner_user_id: string;
  session_id?: string;
  context: AiContextMessage[];
}

/** A1：用户主动提问（消息以 ? 或 ？ 结尾） */
export interface PersonaQuestionRequest extends AiRequestBase {
  scene: typeof AI_SCENE.PERSONA_QUESTION;
  message: string;
}

/** A3：自由聊天 */
export interface PersonaChatRequest extends AiRequestBase {
  scene: typeof AI_SCENE.PERSONA_CHAT;
  message: string;
}

/** A2：用户针对某条 AI 回答提交纠正 */
export interface PersonaCorrectionRequest extends AiRequestBase {
  scene: typeof AI_SCENE.PERSONA_CORRECTION;
  original_question: string;
  original_answer: string;
  correction: string;
}

/** A4：他人向提问箱提问，由箱主分身作答 */
export interface InboxQuestionRequest extends AiRequestBase {
  scene: typeof AI_SCENE.INBOX_QUESTION;
  question_id: string;
  /** 问题内容 */
  message: string;
  asker_user_id?: string;
  is_anonymous?: boolean;
}

/** A5：AI 主动引导 */
export interface PersonaGuideRequest extends AiRequestBase {
  scene: typeof AI_SCENE.PERSONA_GUIDE;
  /** 引导阶段：opening / deepening / wrap_up */
  stage?: string;
  /** 触发来源：first_entry / manual / regenerate */
  trigger: string;
}

export type AiRequest =
  | PersonaQuestionRequest
  | PersonaChatRequest
  | PersonaCorrectionRequest
  | InboxQuestionRequest
  | PersonaGuideRequest;

export interface AiErrorInfo {
  code: string;
  message: string;
}

/** 统一响应：业务层只读取 content，失败一律以 AppError 抛出 */
export interface AiResponse {
  request_id: string;
  /** 算法侧消息 ID（与业务库 messages.id 无关） */
  message_id: string;
  scene: AiScene;
  content: string;
  status: 'success' | 'failed';
  error: AiErrorInfo | null;
}
