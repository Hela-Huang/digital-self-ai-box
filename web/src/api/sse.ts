/**
 * 手工解析 `text/event-stream`。
 * EventSource 只支持 GET，而聊天与纠正都是 POST，因此统一用 fetch + ReadableStream 读取，
 * 按空行切分事件块，再逐行解析 `event:` 与 `data:`（`data:` 可多行，以换行拼接）。
 */

export interface SseEvent {
  event: string;
  data: string;
}

/** 事件块分隔符：服务端使用 `\n\n`，同时兼容 `\r\n\r\n` */
const BLOCK_SEPARATOR = /\r?\n\r?\n/;

function parseBlock(block: string): SseEvent | null {
  let event = 'message';
  const dataLines: string[] = [];

  for (const rawLine of block.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    // 空行与以 `:` 开头的注释行（心跳）直接跳过
    if (line.length === 0 || line.startsWith(':')) {
      continue;
    }

    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }
  return { event, data: dataLines.join('\n') };
}

/** 逐块读取并回调事件；流结束时把缓冲区里剩余的未闭合块也派发出去 */
export async function readEventStream(
  response: Response,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const body = response.body;
  if (!body) {
    throw new Error('当前环境不支持流式读取响应');
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const drain = (): void => {
    let match = BLOCK_SEPARATOR.exec(buffer);
    while (match !== null) {
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const parsed = parseBlock(block);
      if (parsed) {
        onEvent(parsed);
      }
      match = BLOCK_SEPARATOR.exec(buffer);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      drain();
    }
    buffer += decoder.decode();
    drain();
    if (buffer.trim().length > 0) {
      const parsed = parseBlock(buffer);
      if (parsed) {
        onEvent(parsed);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
