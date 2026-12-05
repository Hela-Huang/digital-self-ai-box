import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** server 包根目录（src/ 的上一级），用于把相对路径稳定解析为绝对路径 */
export const serverRoot = fileURLToPath(new URL('../', import.meta.url));

function loadDotEnv(): void {
  const candidates = [path.join(serverRoot, '.env'), path.join(serverRoot, '..', '.env')];
  for (const file of candidates) {
    if (existsSync(file)) {
      // 已存在的真实环境变量优先于 .env 文件
      loadEnvFile(file);
      return;
    }
  }
}

loadDotEnv();

/** 环境变量里的布尔值：仅接受 1/true/yes/on，其余（含未设置）均为 false */
const booleanFromEnv = z
  .string()
  .optional()
  .transform((value) => value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase()));

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  JWT_SECRET: z.string().min(1).default('change-me-in-production'),
  DATABASE_PATH: z.string().min(1).default('./data/ai-box.db'),
  AI_PROVIDER: z.enum(['mock', 'http']).default('mock'),
  AI_SERVICE_URL: z.string().default('http://localhost:4000'),
  AI_SERVICE_TOKEN: z.string().default(''),
  // 单次算法请求超时（毫秒），仅 AI_PROVIDER=http 时生效
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
  // Mock 流式每段之间的延迟（毫秒）与随机失败概率（0–1）
  AI_MOCK_CHUNK_DELAY_MS: z.coerce.number().int().min(0).default(40),
  AI_MOCK_FAIL_RATE: z.coerce.number().min(0).max(1).default(0),
  CORS_ORIGIN: z.string().default(''),
  // 登录态
  TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(604800),
  COOKIE_SECURE: booleanFromEnv,
  // 是否信任反向代理透传的 X-Forwarded-For（经 nginx/负载均衡反代部署时开启）
  TRUST_PROXY: booleanFromEnv,
  // 限流阈值（可按环境覆盖，测试用低阈值验证触发）
  RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_LOGIN_WINDOW_MS: z.coerce.number().int().min(1000).default(300_000),
  RATE_LIMIT_REGISTER_MAX: z.coerce.number().int().min(1).default(5),
  RATE_LIMIT_REGISTER_WINDOW_MS: z.coerce.number().int().min(1000).default(600_000),
  RATE_LIMIT_CHAT_MAX: z.coerce.number().int().min(1).default(30),
  RATE_LIMIT_CHAT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_CORRECTION_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_CORRECTION_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_REGENERATE_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_REGENERATE_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_GUIDE_MAX: z.coerce.number().int().min(1).default(5),
  RATE_LIMIT_GUIDE_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_QUESTION_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_QUESTION_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  // 进程内异步任务队列并发数（A4 回答生成）
  JOB_CONCURRENCY: z.coerce.number().int().min(1).default(2),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  return envSchema.parse(source);
}

export function buildConfig(env: Env) {
  return {
    port: env.PORT,
    jwtSecret: env.JWT_SECRET,
    databasePath: path.resolve(serverRoot, env.DATABASE_PATH),
    aiProvider: env.AI_PROVIDER,
    aiServiceUrl: env.AI_SERVICE_URL,
    aiServiceToken: env.AI_SERVICE_TOKEN,
    aiRequestTimeoutMs: env.AI_REQUEST_TIMEOUT_MS,
    aiMockChunkDelayMs: env.AI_MOCK_CHUNK_DELAY_MS,
    aiMockFailRate: env.AI_MOCK_FAIL_RATE,
    corsOrigin: env.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    tokenTtlSeconds: env.TOKEN_TTL_SECONDS,
    cookieSecure: env.COOKIE_SECURE,
    trustProxy: env.TRUST_PROXY,
    rateLimitLoginMax: env.RATE_LIMIT_LOGIN_MAX,
    rateLimitLoginWindowMs: env.RATE_LIMIT_LOGIN_WINDOW_MS,
    rateLimitRegisterMax: env.RATE_LIMIT_REGISTER_MAX,
    rateLimitRegisterWindowMs: env.RATE_LIMIT_REGISTER_WINDOW_MS,
    rateLimitChatMax: env.RATE_LIMIT_CHAT_MAX,
    rateLimitChatWindowMs: env.RATE_LIMIT_CHAT_WINDOW_MS,
    rateLimitCorrectionMax: env.RATE_LIMIT_CORRECTION_MAX,
    rateLimitCorrectionWindowMs: env.RATE_LIMIT_CORRECTION_WINDOW_MS,
    rateLimitRegenerateMax: env.RATE_LIMIT_REGENERATE_MAX,
    rateLimitRegenerateWindowMs: env.RATE_LIMIT_REGENERATE_WINDOW_MS,
    rateLimitGuideMax: env.RATE_LIMIT_GUIDE_MAX,
    rateLimitGuideWindowMs: env.RATE_LIMIT_GUIDE_WINDOW_MS,
    rateLimitQuestionMax: env.RATE_LIMIT_QUESTION_MAX,
    rateLimitQuestionWindowMs: env.RATE_LIMIT_QUESTION_WINDOW_MS,
    jobConcurrency: env.JOB_CONCURRENCY,
  };
}

export type AppConfig = ReturnType<typeof buildConfig>;

export const config: AppConfig = buildConfig(parseEnv());
