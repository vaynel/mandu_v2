// AI 팀원의 세션으로 개발 서버의 화면을 열어 스크린샷을 남긴다. 화면을 사람과 같이 보며 리뷰할 때 쓴다.
//   node infra/dev-host/agent-view.mjs <상태 파일> <주소> <저장할 PNG> [너비] [높이]
// 상태 파일은 dev-host.sh agent-session 이 만든다. 화면을 읽기만 하고 아무것도 누르지 않는다.
import { chromium } from '@playwright/test';

const [stateFile, url, out, width = '1280', height = '860'] = process.argv.slice(2);
if (!stateFile || !url || !out) {
  console.error('사용법: agent-view.mjs <상태 파일> <주소> <저장할 PNG> [너비] [높이]');
  process.exit(2);
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ storageState: stateFile, locale: 'ko-KR', viewport: { width: Number(width), height: Number(height) } });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text().slice(0, 200));
  });
  const response = await page.goto(url, { waitUntil: 'networkidle' });
  await page.screenshot({ path: out, fullPage: true });
  console.log(`응답: ${response?.status()}  제목: ${await page.title()}`);
  console.log(`큰 제목: ${(await page.getByRole('heading').allTextContents()).slice(0, 6).join(' / ')}`);
  console.log(`콘솔 오류: ${problems.length === 0 ? '없음' : problems.join(' | ')}`);
} finally {
  await browser.close();
}
