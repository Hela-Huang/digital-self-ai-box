declare module 'fastify' {
  interface FastifyInstance {
    /** 进程内任务队列，服务启动恢复与测试等待都需要访问 */
    jobQueue: JobQueue;
  }
}

export interface JobQueueOptions {
  /** 同时执行的任务数上限 */
  concurrency: number;
  /** 单个任务的执行体；任务内部必须用条件更新抢占状态 */
  run(questionId: string): Promise<void>;
  /** 任务自身抛出未捕获异常时的兜底回调（任务内部已处理的失败不会走到这里） */
  onError?(error: unknown, questionId: string): void;
}

/**
 * 进程内任务队列：无需 Redis，状态落库可恢复。
 * 同一 questionId 在排队期间只保留一份；真正防重复执行依赖任务内的条件更新抢占。
 */
export class JobQueue {
  private readonly concurrency: number;
  private readonly run: (questionId: string) => Promise<void>;
  private readonly onError?: (error: unknown, questionId: string) => void;
  private readonly waiting: string[] = [];
  private readonly queued = new Set<string>();
  private running = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(options: JobQueueOptions) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency));
    this.run = options.run;
    this.onError = options.onError;
  }

  enqueue(questionId: string): void {
    if (this.queued.has(questionId)) return;
    this.queued.add(questionId);
    this.waiting.push(questionId);
    this.pump();
  }

  /** 排队中与执行中的任务总数 */
  get size(): number {
    return this.waiting.length + this.running;
  }

  /** 队列清空且无任务执行时兑现，用于启动恢复与测试等待 */
  onIdle(): Promise<void> {
    if (this.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private pump(): void {
    while (this.running < this.concurrency && this.waiting.length > 0) {
      const questionId = this.waiting.shift() as string;
      this.queued.delete(questionId);
      this.running += 1;

      void this.run(questionId)
        .catch((error: unknown) => {
          this.onError?.(error, questionId);
        })
        .finally(() => {
          this.running -= 1;
          this.pump();
          this.settleIdle();
        });
    }
  }

  private settleIdle(): void {
    if (this.size > 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
