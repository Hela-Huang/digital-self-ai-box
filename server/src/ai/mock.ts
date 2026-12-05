import { AppError } from '../lib/errors.js';
import {
  type AiProvider,
  type AiStreamListener,
  CHUNK_MAX_LENGTH,
  CHUNK_MIN_LENGTH,
  chunkText,
  normalizeContext,
  successResponse,
} from './provider.js';
import {
  AI_SCENE,
  type AiContextMessage,
  type AiRequest,
  type AiResponse,
  type InboxQuestionRequest,
  type PersonaCorrectionRequest,
  type PersonaGuideRequest,
} from './types.js';

export interface MockProviderOptions {
  /** 流式每段之间的延迟（毫秒），测试中设为 0 */
  chunkDelayMs?: number;
  /** 随机失败概率（0–1） */
  failRate?: number;
}

/** 故障注入标记：出现在输入内容中即触发对应异常 */
export const MOCK_FAIL_MARKER = '[[mock:fail]]';
export const MOCK_TIMEOUT_MARKER = '[[mock:timeout]]';
export const MOCK_EMPTY_MARKER = '[[mock:empty]]';

const MARKER_PATTERN = /\[\[mock:[a-z_]+\]\]/g;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function brief(text: string, max: number): string {
  const points = Array.from(text.trim());
  return points.length > max ? `${points.slice(0, max).join('')}…` : points.join('');
}

function lastUserMessage(context: AiContextMessage[]): string | null {
  for (let index = context.length - 1; index >= 0; index -= 1) {
    const item = context[index];
    if (item && item.role === 'user' && item.content.trim().length > 0) {
      return item.content;
    }
  }
  return null;
}

function composeQuestionAnswer(message: string, context: AiContextMessage[]): string {
  const previous = lastUserMessage(context);
  const lead = previous
    ? `结合你之前提到的「${brief(previous, 18)}」，`
    : '这是你第一次问我问题，';

  return (
    `关于「${brief(message, 24)}」，我先说说我的理解。${lead}` +
    '我会先把最关键的一点讲清楚，再补充你可能关心的细节。' +
    '如果我的理解有偏差，你可以直接纠正我，我会按你的说法调整。'
  );
}

function composeChatReply(message: string, context: AiContextMessage[]): string {
  const previous = lastUserMessage(context);
  const lead = previous
    ? `顺着我们前面聊到的「${brief(previous, 18)}」往下想，`
    : '我们刚开始聊，我先说说我的想法：';

  return (
    `收到，你说的是「${brief(message, 24)}」。${lead}` +
    '我觉得这件事可以分两层看：一层是你现在的真实感受，另一层是你希望我以后怎么回应。' +
    '你可以再多讲一点，我会慢慢记住你的偏好。'
  );
}

function composeCorrectionReply(request: PersonaCorrectionRequest): string {
  return (
    `明白了，你的纠正我已采纳：「${brief(request.correction, 40)}」。` +
    `我之前的回答是「${brief(request.original_answer, 40)}」，确实不够准确。` +
    `关于「${brief(request.original_question, 24)}」，以后我会按你纠正后的说法来回答，不再沿用之前的表述。`
  );
}

function composeInboxAnswer(request: InboxQuestionRequest): string {
  return (
    '你好，我是这个提问箱主人的 AI 分身，我替他来回答。' +
    `你问的是「${brief(request.message, 24)}」。` +
    '按我一贯的做法，这类问题我会先确认事实，再给出自己的判断；比起速度，我更在意把事情做对。' +
    '以上是我的回答，细节以我本人的最终确认为准。'
  );
}

function composeGuide(request: PersonaGuideRequest): string {
  switch (request.stage) {
    case 'deepening':
      return (
        '我们继续往下聊一层。' +
        '在你最近做过的事情里，哪一件最让你觉得自己做得不错？为什么？'
      );
    case 'wrap_up':
      return '我们快聊完了，最后确认一件事：你希望我回答别人问题时，语气更直接一些，还是更温和一些？';
    default:
      return (
        '你好，我是你的 AI 分身。接下来我会通过几个问题慢慢了解你，把我培养成更像你的样子。' +
        '第一个问题：你最希望别人提起你时，用哪三个词来形容你？'
      );
  }
}

function composeReply(request: AiRequest, context: AiContextMessage[]): string {
  switch (request.scene) {
    case AI_SCENE.PERSONA_QUESTION:
      return composeQuestionAnswer(request.message, context);
    case AI_SCENE.PERSONA_CHAT:
      return composeChatReply(request.message, context);
    case AI_SCENE.PERSONA_CORRECTION:
      return composeCorrectionReply(request);
    case AI_SCENE.INBOX_QUESTION:
      return composeInboxAnswer(request);
    case AI_SCENE.PERSONA_GUIDE:
      return composeGuide(request);
  }
}

/** 汇总所有可能携带用户输入的字段，用于故障注入探测 */
function probeText(request: AiRequest): string {
  switch (request.scene) {
    case AI_SCENE.PERSONA_QUESTION:
    case AI_SCENE.PERSONA_CHAT:
      return request.message;
    case AI_SCENE.PERSONA_CORRECTION:
      return [request.correction, request.original_question, request.original_answer].join('\n');
    case AI_SCENE.INBOX_QUESTION:
      return request.message;
    case AI_SCENE.PERSONA_GUIDE:
      return request.trigger;
  }
}

function assertNoFault(request: AiRequest, failRate: number): void {
  const probe = probeText(request);

  if (probe.includes(MOCK_TIMEOUT_MARKER)) {
    throw new AppError('AI_TIMEOUT');
  }
  if (probe.includes(MOCK_FAIL_MARKER)) {
    throw new AppError('AI_SERVICE_ERROR');
  }
  if (probe.includes(MOCK_EMPTY_MARKER)) {
    throw new AppError('AI_EMPTY_OUTPUT');
  }
  if (failRate > 0 && Math.random() < failRate) {
    throw new AppError('AI_SERVICE_ERROR');
  }
}

/**
 * 内置拟真回复实现：算法服务未就绪时也能跑通全链路。
 * 支持延迟、超时、失败、空内容四类故障注入，便于前端实测异常态。
 */
export class MockProvider implements AiProvider {
  private readonly chunkDelayMs: number;
  private readonly failRate: number;

  constructor(options: MockProviderOptions = {}) {
    this.chunkDelayMs = options.chunkDelayMs ?? 40;
    this.failRate = options.failRate ?? 0;
  }

  async generate(request: AiRequest): Promise<AiResponse> {
    assertNoFault(request, this.failRate);
    const context = normalizeContext(request.context);
    const content = composeReply(request, context).replace(MARKER_PATTERN, '');
    return successResponse(request, content);
  }

  async stream(request: AiRequest, onEvent: AiStreamListener): Promise<AiResponse> {
    assertNoFault(request, this.failRate);
    const context = normalizeContext(request.context);
    const content = composeReply(request, context).replace(MARKER_PATTERN, '');

    for (const chunk of chunkText(content, CHUNK_MIN_LENGTH, CHUNK_MAX_LENGTH)) {
      await sleep(this.chunkDelayMs);
      onEvent({ type: 'delta', text: chunk });
    }

    return successResponse(request, content);
  }
}
