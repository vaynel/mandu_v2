import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // 단위 시험은 빌드 결과가 아니라 원본을 직접 읽는다. 빌드하지 않은 환경에서도 같은 결과가 나온다.
  resolve: {
    alias: {
      '@mandu/contracts': source('./packages/contracts/src/index.ts'),
      '@mandu/db': source('./packages/db/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
  },
});
