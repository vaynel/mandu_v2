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
  // 기준 파일의 이름에 기기 이름을 넣지 않는다. 로컬과 CI가 같은 기준을 쓴다.
  snapshotPathTemplate: '{testDir}/snapshots/{arg}{ext}',
  // 화면 시험은 한국어 브라우저에서 시작한다. 언어 전환은 시험 안에서 따로 확인한다.
  use: {
    baseURL: apiUrl,
    locale: 'ko-KR',
    // 서버에 따라 Playwright의 기본 옵션(소프트웨어 그래픽) 때문에 브라우저가 화면을 그리지 못해 모든 화면 시험이 시간 초과로 끝난다.
    // 그럴 때만 MANDU_PW_NO_SWIFTSHADER=1로 그 옵션을 뺀다.
    launchOptions: process.env.MANDU_PW_NO_SWIFTSHADER ? { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] } : {},
  },
  // API 서버를 시험 DB와 시험 로그인 서버에 붙여 띄운다. 먼저 빌드돼 있어야 한다(npm run test:acceptance).
  webServer: {
    command: 'node ../../apps/api/dist/server.js',
    url: `${apiUrl}/healthz`,
    // 빌드한 화면도 같은 서버가 함께 제공한다.
    // 묶은 mandu 명령(mandu.mjs)도 같은 서버가 내려 준다. 시험이 그 파일을 받아 서버를 붙인다.
    env: {
      ...apiServerEnv,
      MANDU_WEB_DIR: fileURLToPath(new URL('../../apps/web/dist', import.meta.url)),
      MANDU_CLI_DIR: fileURLToPath(new URL('../../apps/worker/dist', import.meta.url)),
    },
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
