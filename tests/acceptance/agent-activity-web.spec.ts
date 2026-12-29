import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type Browser, expect, type Page, request, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, migratorDb } from './env.js';
import { addAgentToken, addProject, addSignedInAgent, addSignedInUser, bearer, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { write } from './http.js';

/* AI 작업 과정의 화면: 대시보드의 AI 작업 현황, 업무 상세의 상태와 진행 상황과 작업 기록, 칸반 카드의 확인 필요.
   잇고 끊는 규칙은 agent-activity.spec.ts가 확인하고, 여기서는 화면이 그 값을 보이는지 본다. */

const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1280, height: 900 } };
const SHOTS_DIR = process.env.MANDU_SHOTS_DIR;
let owner: Pool;
test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
});
test.afterAll(() => owner.end());

const newKey = () => Buffer.from(randomUUID().replaceAll('-', '').repeat(2), 'hex').toString('base64url');

async function seed() {
  const lead = await addSignedInUser(owner, 'JaeHyun Kim', secret);
  // 도구마다 다른 AI 팀원이다.
  const teammate = async (name: string) => {
    const user = await addSignedInAgent(owner, name, secret, lead.id);
    await owner.query('update mandu.users set display_name = $2 where id = $1', [user.id, name]);
    return user;
  };
  const [claude, codex, antigravity] = [await teammate('Claude'), await teammate('Codex'), await teammate('Antigravity')];
  const project = await addProject(owner, `만두 개발 ${randomUUID().slice(0, 8)}`, lead.id, { [claude.id]: 'member', [codex.id]: 'member', [antigravity.id]: 'member' });
  const context = (token: string) => request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(token) });
  const [here, dev3, onCodex, onAntigravity] = await Promise.all([context(claude.agentToken!), addAgentToken(owner, claude.id, 'dev3').then(context), context(codex.agentToken!), context(antigravity.agentToken!)]);
  const begin = async (api: APIRequestContext, title: string, progress?: Record<string, string>) => {
    const [maker, user, tool] = api === onCodex ? [api, codex, 'codex'] : api === onAntigravity ? [api, antigravity, 'antigravity'] : [here, claude, 'claude-code'];
    const created = (await (await write(maker, `/worker/v1/projects/${project.publicId}/tasks`, { title, ownerId: user.publicId, goal: '목표를 적은 글' })).json()).task as { id: string; version: number };
    const started = await maker.patch(`/worker/v1/tasks/${created.id}`, { data: { update: { operationId: randomUUID(), expectedVersion: created.version }, params: { status: 'active' } } });
    expect(started.status(), await started.text()).toBe(200);
    const session = newKey();
    const signal = async (kind: string, extra: object = {}) => {
      const response = await api.post('/worker/v1/agent-signals', { data: { session, tool, signal: kind, at: new Date().toISOString(), ...extra } });
      expect(response.status(), await response.text()).toBe(200);
    };
    await signal('link', { taskId: created.id });
    if (progress !== undefined) expect((await write(api, `/worker/v1/tasks/${created.id}/progress`, { done: '', remaining: '', next: '', ...progress })).status()).toBe(201);
    return { id: created.id, signal };
  };
  /** 마지막 활동과 시작을 분만큼 앞당긴다. */
  const age = (id: string, minutes: number) =>
    owner.query("update mandu.agent_work w set active_at = active_at - $2 * interval '1 minute', started_at = started_at - $2 * interval '1 minute' where task_id = (select id from mandu.tasks where public_id = $1)", [id, minutes]);
  return { lead, project, here, dev3, onCodex, onAntigravity, begin, age, dispose: () => Promise.all([here, dev3, onCodex, onAntigravity].map((api) => api.dispose())) };
}

async function open(browser: Browser, user: SeededUser, options: Parameters<Browser['newContext']>[0]) {
  const context = await browser.newContext({ baseURL: apiUrl, locale: 'ko-KR', timezoneId: 'Asia/Seoul', ...options });
  await context.addCookies([{ name: SESSION_COOKIE, value: user.sessionToken, url: apiUrl }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return { context, page, errors };
}

/** 화면이 가로로 밀리지 않고, 손가락 기기에서는 화면 안의 줄과 단추가 44px 이상인지. 누르는 영역만 넓힌 요소가 있는 업무 화면은 controls를 끈다. */
async function fits(page: Page, controls = true): Promise<void> {
  const width = page.viewportSize()!.width;
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
  expect(await page.evaluate("(() => { const main = document.querySelector('main'); return main.scrollWidth - main.clientWidth; })()")).toBe(0);
  if (width > 400 || !controls) return;
  for (const control of await page.getByRole('main').locator('button, a.flex, a.inline-flex').all()) {
    if (await control.isVisible()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
  }
}

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  // 화면 안에서 미는 내용까지 한 장에 담게 창을 길게 늘린다.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: name.startsWith('task') ? 1700 : 900 });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.screenshot({ path: `${SHOTS_DIR}/${name}-${size.width}-${theme}.png`, animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize(size);
}
/** 탭을 가렸다가 다시 본 것처럼 알린다. */
const revisit = async (page: Page) => {
  await page.waitForTimeout(2100);
  await page.evaluate(`(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  })()`);
};

for (const size of [PHONE, DESK]) {
  const width = size.viewport.width;
  test(`${width}px에서 AI 작업 현황과 업무 상세가 네 가지 상태를 보이고, 탭을 다시 보면 새로 읽는다`, async ({ browser }) => {
    test.setTimeout(60_000);
    const { lead, project, dev3, here, begin, age, dispose } = await seed();
    const stuck = await begin(dev3, 'GitHub 연동', { done: '저장소 연결, 변경 내용 조회', remaining: '변경 내용 비교 화면, 전체 시험', next: '비교 화면의 목록 구현' });
    const busy = await begin(here, 'AI 작업 과정 자동 기록', { done: '설계', remaining: '화면 구현\n전체 시험', next: '화면 구현' });
    const waiting = await begin(here, '알림 보내기');
    const ended = await begin(here, 'Wiki 문서 등록', { done: '문서 등록' });
    await waiting.signal('stop');
    await ended.signal('end');
    await age(stuck.id, 125);
    await age(busy.id, 3);
    await age(waiting.id, 12);

    const { context, page, errors } = await open(browser, lead, size);
    await page.goto(`/projects/${project.publicId}/dashboard`);
    const board = page.getByRole('region', { name: 'AI 작업', exact: true });
    // 세 건까지 보이고 나머지는 편다. 서버와 AI의 이름은 업무 상세에 있다.
    await expect(board.getByRole('listitem')).toHaveCount(3);
    await board.getByRole('button', { name: '1건 더 보기' }).click();
    await expect(board.getByRole('listitem')).toHaveCount(4);
    const rows = await board.getByRole('listitem').allInnerTexts();
    expect(rows.map((row) => row.split('\n').filter((line) => line !== ''))).toEqual([
      ['GitHub 연동', '2시간 전', '확인 필요, 남음: 변경 내용 비교 화면, 전체 시험', 'Claude Code'],
      ['AI 작업 과정 자동 기록', '3분 전', '작업 중, 다음: 화면 구현', 'Claude Code'],
      ['알림 보내기', '12분 전', '입력 대기, 진행 상황 기록 없음', 'Claude Code'],
      ['Wiki 문서 등록', '방금', '종료, 남은 작업 없음', 'Claude Code'],
    ]);
    await fits(page);
    await shots(page, 'dashboard');

    // 화면을 켜 둔 동안 바뀐 것은 탭을 다시 볼 때 보인다.
    await waiting.signal('activity');
    await revisit(page);
    await expect(board.getByRole('listitem').filter({ hasText: '알림 보내기' })).toContainText('작업 중');

    // 줄을 누르면 업무 상세로 간다.
    await board.getByRole('link', { name: /GitHub 연동/ }).click();
    const status = page.getByRole('region', { name: 'AI 작업 상태' });
    await expect(status).toContainText('확인 필요');
    await expect(status).toContainText('활동이 없습니다. dev3 서버에서 AI가 실행 중인지 확인해 주세요');
    const progress = page.getByRole('region', { name: '진행 상황' });
    for (const text of ['완료한 작업', '저장소 연결, 변경 내용 조회', '남은 작업', '변경 내용 비교 화면, 전체 시험', '다음 작업', '비교 화면의 목록 구현']) await expect(progress).toContainText(text);
    const log = page.getByRole('region', { name: '작업 기록' });
    expect((await log.getByRole('listitem').allInnerTexts()).map((row) => row.split('\n')[0])).toEqual(['진행 상황 기록', '작업 시작']);
    await expect(log).toContainText('Claude, dev3 서버의 Claude Code, ');
    await fits(page);
    await shots(page, 'task-attention');

    // 켜 둔 업무 상세도 다시 볼 때 상태만 새로 읽는다. 기록이 길면 다섯 건만 보이고 펴고 접는다.
    await stuck.signal('stop');
    for (let index = 0; index < 5; index += 1) await write(dev3, `/worker/v1/tasks/${stuck.id}/progress`, { done: `${index}`, remaining: '', next: '' });
    await revisit(page);
    await expect(status).toContainText('AI가 입력을 기다립니다');
    await expect(progress).toContainText('없음');
    await expect(log.getByRole('listitem')).toHaveCount(5);
    await fits(page);
    await log.getByRole('button', { name: '모두 보기' }).click();
    await expect(log.getByRole('listitem')).toHaveCount(7);
    await shots(page, 'task-waiting');
    for (const [name, task] of [['working', busy], ['ended', ended]] as const) {
      await page.goto(`/projects/${project.publicId}/tasks/${task.id}`);
      await expect(status).toContainText(name === 'working' ? '작업 중' : '종료');
      await fits(page);
      await shots(page, `task-${name}`);
    }
    expect(errors).toEqual([]);
    await context.close();
    await dispose();
  });
}

test('켜 둔 화면은 1분마다 지난 시간을 다시 계산해 확인 필요로 바꾸고, 5분마다 새로 읽는다', async ({ browser }) => {
  const { lead, project, here, begin, age, dispose } = await seed();
  const task = await begin(here, '하는 업무');
  await age(task.id, 28);
  const { context, page, errors } = await open(browser, lead, PHONE);
  let reads = 0;
  page.on('request', (request) => (request.url().endsWith('/agent-work') ? (reads += 1) : undefined));
  // 보는 쪽의 시계가 두 시간 어긋나 있어도 서버의 시각으로 계산한다.
  await page.clock.install({ time: Date.now() + 2 * 3_600_000 });
  await page.goto(`/projects/${project.publicId}/dashboard`);
  const row = page.getByRole('region', { name: 'AI 작업', exact: true }).getByRole('listitem');
  await expect(row).toContainText('작업 중');
  await expect(row).toContainText('28분 전');
  await page.clock.runFor(3 * 60_000);
  await expect(row).toContainText('확인 필요');
  await expect(row).toContainText('31분 전');
  expect(reads).toBe(1);
  await task.signal('activity');
  await page.clock.runFor(2 * 60_000 + 1000);
  await expect(row).toContainText('방금');
  expect(reads).toBe(2);
  expect(errors).toEqual([]);
  await context.close();
  await dispose();
});

test('칸반 카드에는 확인이 필요한 것만 표시하고, 영어로도 보이며, AI 작업이 없으면 그 자리를 그리지 않는다', async ({ browser }) => {
  const { lead, project, here, begin, age, dispose } = await seed();
  const stuck = await begin(here, '멈춘 업무');
  await begin(here, '하는 업무');
  await age(stuck.id, 31);
  for (const size of [PHONE, DESK]) {
    const { context, page, errors } = await open(browser, lead, size);
    await page.goto(`/projects/${project.publicId}`);
    await expect(page.locator('[data-task]').filter({ hasText: '멈춘 업무' })).toContainText('확인 필요');
    await expect(page.locator('[data-task]').filter({ hasText: '하는 업무' })).not.toContainText('확인 필요');
    await fits(page, false);
    await shots(page, 'board');
    expect(errors).toEqual([]);
    await context.close();
  }
  const { context, page } = await open(browser, lead, { ...PHONE, locale: 'en-US' });
  await page.goto(`/projects/${project.publicId}/dashboard`);
  const board = page.getByRole('region', { name: 'AI work' });
  await expect(board).toContainText('Needs a check');
  await expect(board).toContainText('31 min ago');
  await fits(page);
  await shots(page, 'dashboard-en');

  const empty = await addProject(owner, `빈 프로젝트 ${randomUUID().slice(0, 8)}`, lead.id);
  await page.goto(`/projects/${empty.publicId}/dashboard`);
  await expect(page.getByRole('main')).toContainText('Nothing is waiting on you');
  await expect(page.getByRole('region', { name: 'AI work' })).toHaveCount(0);
  const plain = (await (await context.request.post(`/api/v1/projects/${empty.publicId}/tasks`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { title: 'Plain' } } })).json()).task as { id: string };
  await page.goto(`/projects/${empty.publicId}/tasks/${plain.id}`);
  await expect(page.getByRole('heading', { name: 'Plain' })).toBeVisible();
  await expect(page.getByRole('region', { name: /AI work|Progress|Work log/ })).toHaveCount(0);
  await context.close();
  await dispose();
});

for (const size of [PHONE, DESK]) {
  test(`${size.viewport.width}px에서 도구마다 이름이 구분되고, 종료를 알리지 않는 Antigravity의 오래된 입력 대기는 종료 여부를 알 수 없다고 보인다`, async ({ browser }) => {
    const { lead, project, here, onCodex, onAntigravity, begin, age, dispose } = await seed();
    await begin(here, '화면 구현', { next: '업무 상세의 상태' });
    const codex = await begin(onCodex, '검색 속도 개선', { done: '느린 조회 찾기', remaining: '색인 추가', next: '색인 추가' });
    const fresh = await begin(onAntigravity, '안내 문구 정리');
    const old = await begin(onAntigravity, '아이콘 교체', { done: '목록 작성', remaining: '교체', next: '교체' });
    await codex.signal('stop');
    await fresh.signal('stop');
    await old.signal('stop');
    await age(codex.id, 45);
    await age(old.id, 180);
    const { context, page, errors } = await open(browser, lead, size);
    await page.goto(`/projects/${project.publicId}/dashboard`);
    const row = (title: string) => page.getByRole('region', { name: 'AI 작업', exact: true }).getByRole('listitem').filter({ hasText: title });
    await page.getByRole('button', { name: '1건 더 보기' }).click();
    await expect(row('화면 구현')).toContainText('Claude Code');
    await expect(row('검색 속도 개선')).toContainText(/45분 전.*Codex/s);
    await expect(row('검색 속도 개선')).not.toContainText('알 수 없음');
    await expect(row('안내 문구 정리')).toContainText(/방금.*Antigravity/s);
    await expect(row('안내 문구 정리')).not.toContainText('알 수 없음');
    await expect(row('아이콘 교체')).toContainText('입력 대기');
    await expect(row('아이콘 교체')).toContainText(/3시간 전.*종료 여부 알 수 없음/s);
    await fits(page);
    await shots(page, 'dashboard-tools');
    await row('아이콘 교체').getByRole('link').click();
    await expect(page.getByRole('region', { name: 'AI 작업 상태' })).toContainText('Antigravity는 대화를 닫아도 알려 주지 않습니다. dev-host 서버에서 대화가 열려 있는지 확인해 주세요');
    const log = page.getByRole('region', { name: '작업 기록' }).getByRole('listitem');
    await expect(log.filter({ hasText: '작업 시작' })).toContainText('dev-host 서버의 Antigravity, ');
    await expect(log.filter({ hasText: '진행 상황 기록' })).not.toContainText('서버의');
    await fits(page);
    await shots(page, 'task-antigravity');
    expect(errors).toEqual([]);
    await context.close();
    await dispose();
  });
}

for (const size of [PHONE, DESK]) {
  test(`${size.viewport.width}px 업무 상세에서 동시 작업과 올리지 않은 변경을 구분하고 이어받을 위치를 한 번만 보인다`, async ({ browser }) => {
    const { lead, project, here, dev3, begin, dispose } = await seed();
    const task = await begin(here, '업무 목록 검색 개선');
    const signal = await dev3.post('/worker/v1/agent-signals', {
      data: { session: newKey(), tool: 'claude-code', signal: 'link', at: new Date().toISOString(), taskId: task.id },
    });
    expect(signal.status()).toBe(200);
    const path = `/worker/v1/tasks/${task.id}/progress`;
    const fields = { done: '제목과 본문 검색', remaining: '모바일 검색 결과 확인', next: '긴 제목의 줄바꿈 확인', repository: 'web', branch: 'feat/task-search', unpushed: true };
    expect((await write(here, path, fields)).status()).toBe(201);
    const url = `/projects/${project.publicId}/tasks/${task.id}`;
    const { context, page, errors } = await open(browser, lead, size);
    await page.goto(url);
    const status = page.getByRole('region', { name: 'AI 작업 상태' });
    for (const text of ['대화 2개 동시 작업 중', 'dev-host', 'dev3']) await expect(status).toContainText(text);
    const progress = page.getByRole('region', { name: '진행 상황' });
    for (const text of ['저장소 web', '브랜치 feat/task-search', '올리지 않은 변경 있음', 'dev-host 서버에만 있음']) await expect(progress).toContainText(text);
    await expect(page.getByText(/feat\/task-search/)).toHaveCount(1);
    await fits(page);
    await shots(page, 'task-handoff');
    expect(errors).toEqual([]);
    await context.close();
    const branch = 'fix/' + 'W'.repeat(196);
    const repository = 'team/' + 'W'.repeat(135);
    expect((await write(dev3, path, { ...fields, repository, branch, unpushed: false })).status()).toBe(201);
    const en = await open(browser, lead, { ...size, locale: 'en-US' });
    await en.page.goto(url);
    await expect(en.page.getByText('2 conversations working at once')).toBeVisible();
    await expect(en.page.getByText('No unpushed changes')).toBeVisible();
    await expect(en.page.getByText('Branch ' + branch)).toBeVisible();
    await expect(en.page.getByText('Repository ' + repository)).toBeVisible();
    for (const name of [repository, branch]) {
      const value = en.page.getByText(name);
      expect(await value.evaluate((el, width) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= width, size.viewport.width)).toBe(true);
    }
    await fits(en.page);
    await shots(en.page, 'task-handoff-long');
    await en.context.close();
    await dispose();
  });
}
