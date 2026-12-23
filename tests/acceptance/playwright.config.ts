import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { apiServerEnv, apiUrl } from './env.js';

// 시험 환경(infra/compose)이 떠 있어야 한다: npm run env:up
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  timeout: 30_000,
  // 화면 시험은 한국어 브라우저에서 시작한다. 언어 전환은 시험 안에서 따로 확인한다.
  use: { baseURL: apiUrl, locale: 'ko-KR' },
  // API 서버를 시험 DB와 시험 로그인 서버에 붙여 띄운다. 먼저 빌드돼 있어야 한다(npm run test:acceptance).
  webServer: {
    command: 'node ../../apps/api/dist/server.js',
    url: `${apiUrl}/healthz`,
    // 빌드한 화면도 같은 서버가 함께 제공한다.
    env: { ...apiServerEnv, MANDU_WEB_DIR: fileURLToPath(new URL('../../apps/web/dist', import.meta.url)) },
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
