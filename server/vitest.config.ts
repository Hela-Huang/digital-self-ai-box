import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // 每个测试文件独立进程，避免临时数据库互相干扰
    pool: 'forks',
    // 迁移与 scrypt 哈希在多文件并行时较慢，放宽默认 5s 超时避免偶发失败
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
