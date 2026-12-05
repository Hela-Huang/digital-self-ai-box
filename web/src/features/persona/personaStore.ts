import { useSyncExternalStore } from 'react';
import type { FormAlertTone } from '../../design';

/**
 * 培养界面的状态容器。
 *
 * 放在路由出口之上（模块级 store），因此在「培养 AI 分身」与「提问箱审核」之间切换时，
 * 未发送的输入、当前会话、正在进行的生成都不会随页面卸载而丢失：
 * - `draft` / `correctionDrafts`：未发送的输入内容
 * - `sessionId`：当前会话
 * - `busy` / `failures` / `notice`：生成中标记与错误提示
 *
 * 消息本身存放在 TanStack Query 缓存里（同样位于路由出口之上），流式增量直接写入缓存，
 * 因此生成过程中切走再切回仍能看到最终结果。
 */

export type PersonaBusyKind = 'guide' | 'chat' | 'correction' | 'regenerate';

export interface PersonaBusy {
  kind: PersonaBusyKind;
  /** 正在生成的 AI 消息 ID；重新生成在响应返回前未知，为 null */
  messageId: string | null;
}

export interface MessageFailure {
  code: string;
  message: string;
}

export interface PersonaNotice {
  tone: FormAlertTone;
  title: string;
  message?: string;
}

export interface PersonaState {
  draft: string;
  sessionId: string | null;
  correctionDrafts: Record<string, string>;
  openCorrectionId: string | null;
  busy: PersonaBusy | null;
  failures: Record<string, MessageFailure>;
  notice: PersonaNotice | null;
  /** 引导生成失败：不再自动重试，由界面提供显式重试入口 */
  guideFailed: boolean;
}

const initialState: PersonaState = {
  draft: '',
  sessionId: null,
  correctionDrafts: {},
  openCorrectionId: null,
  busy: null,
  failures: {},
  notice: null,
  guideFailed: false,
};

let state: PersonaState = initialState;
const listeners = new Set<() => void>();

/** 当前进行中的流式请求；登出或账号切换时用它中断，避免跨账号写入缓存 */
let activeStream: AbortController | null = null;

/** 已请求过引导的会话：避免 StrictMode 双次挂载与路由往返时重复触发 */
const guideRequested = new Set<string>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function patch(next: Partial<PersonaState>): void {
  state = { ...state, ...next };
  emit();
}

export const personaStore = {
  getState(): PersonaState {
    return state;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  setDraft(draft: string): void {
    if (state.draft !== draft) {
      patch({ draft });
    }
  },

  setSessionId(sessionId: string | null): void {
    if (state.sessionId !== sessionId) {
      patch({ sessionId });
    }
  },

  setCorrectionDraft(messageId: string, value: string): void {
    if (state.correctionDrafts[messageId] === value) {
      return;
    }
    patch({ correctionDrafts: { ...state.correctionDrafts, [messageId]: value } });
  },

  clearCorrectionDraft(messageId: string): void {
    if (!(messageId in state.correctionDrafts)) {
      return;
    }
    const next = { ...state.correctionDrafts };
    delete next[messageId];
    patch({ correctionDrafts: next });
  },

  setOpenCorrectionId(messageId: string | null): void {
    if (state.openCorrectionId !== messageId) {
      patch({ openCorrectionId: messageId });
    }
  },

  setBusy(busy: PersonaBusy | null): void {
    patch({ busy });
  },

  setFailure(messageId: string, failure: MessageFailure): void {
    patch({ failures: { ...state.failures, [messageId]: failure } });
  },

  clearFailure(messageId: string): void {
    if (!(messageId in state.failures)) {
      return;
    }
    const next = { ...state.failures };
    delete next[messageId];
    patch({ failures: next });
  },

  setNotice(notice: PersonaNotice | null): void {
    patch({ notice });
  },

  setGuideFailed(guideFailed: boolean): void {
    if (state.guideFailed !== guideFailed) {
      patch({ guideFailed });
    }
  },

  /** 新建流式请求的控制器；同一时刻只允许一路生成 */
  beginStream(): AbortController {
    activeStream?.abort();
    activeStream = new AbortController();
    return activeStream;
  },

  endStream(controller: AbortController): void {
    if (activeStream === controller) {
      activeStream = null;
    }
  },

  hasGuideRequested(sessionId: string): boolean {
    return guideRequested.has(sessionId);
  },

  markGuideRequested(sessionId: string): void {
    guideRequested.add(sessionId);
  },

  clearGuideRequested(sessionId: string): void {
    guideRequested.delete(sessionId);
  },

  /** 登出或登录态失效时清空，避免上一个账号的草稿与会话残留 */
  reset(): void {
    activeStream?.abort();
    activeStream = null;
    guideRequested.clear();
    state = initialState;
    emit();
  },
};

export function usePersonaState(): PersonaState {
  return useSyncExternalStore(personaStore.subscribe, personaStore.getState, personaStore.getState);
}
