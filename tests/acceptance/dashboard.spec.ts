import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type Browser, expect, type Page, request, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, projectDetail, write } from './http.js';

/* 프로젝트의 대시보드.
   - 처리할 사항은 구성원마다 다르고, 건수가 내 결정함의 그 프로젝트 건수와 같다. 다른 프로젝트의 것은 섞이지 않는다.
   - 업무는 칸반처럼 상위 업무만 세고, 주의에는 이유가 함께 나온다.
   - 구성원이 아닌 사람에게는 없는 프로젝트와 똑같이 거절한다.
   - 휴대전화(390x740)에서 시안과 같은 자료의 양이면 위쪽 줄과 메뉴를 더한 높이가 800px 이하다. */

const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const PHONE = { viewport: { width: 390, height: 740 }, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1280, height: 900 } };
const SHOTS_DIR = process.env.MANDU_SHOTS_DIR;
let owner: Pool;
const contexts: APIRequestContext[] = [];
test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
});
test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await owner.end();
});

interface Human {
  user: SeededUser;
  api: APIRequestContext;
}
interface Dashboard {
  inbox: { total: number; items: Array<{ kind: string; id: string; title: string }> };
  tasks: { todo: number; active: number; review: number; done: number };
  recentDone: Array<{ id: string; title: string; at: string }>;
  recentDecisions: Array<{ id: string; title: string; at: string }>;
  watch: { total: number; items: Array<{ id: string; title: string; dueIn: number | null; onHold: boolean; waitingOn: number }> };
}
type Task = { id: string; version: number };

async function connect(headers: Record<string, string>): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: headers });
  contexts.push(context);
  return context;
}
async function human(label: string): Promise<Human> {
  const user = await addSignedInUser(owner, label, secret);
  return { user, api: await connect({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` }) };
}

const dashboardOf = async (who: Human, project: SeededProject): Promise<Dashboard> => {
  const response = await who.api.get(`/api/v1/projects/${project.publicId}/dashboard`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).dashboard as Dashboard;
};
/** 내 결정함에서 이 프로젝트의 처리할 것. 내가 올린 요청은 뺀다. */
async function inboxOf(who: Human, project: SeededProject): Promise<string[]> {
  const { decisions } = (await (await who.api.get('/api/v1/decisions')).json()) as { decisions: Record<string, { items: Array<{ id: string; project: { id: string } | null; task?: { id: string } }> }> };
  return ['decision', 'document', 'review', 'request'].flatMap((kind) => decisions[kind]!.items.filter((item) => item.project?.id === project.publicId).map((item) => `${kind}:${kind === 'review' || kind === 'request' ? item.task!.id : item.id}`)).sort();
}

/** 소유자, 팀장, 팀원(AI를 책임진다)과 AI 한 명이 있는 프로젝트. */
async function team(name = '만두 개발') {
  const [lead, bob, carol] = await Promise.all([human('JaeHyun Kim'), human('팀장'), human('팀원')]);
  const ai = await addSignedInAgent(owner, 'Claude', secret, carol.user.id);
  const leadAi = await addSignedInAgent(owner, 'Codex', secret, lead.user.id);
  const project = await addProject(owner, name, lead.user.id, { [bob.user.id]: 'admin', [carol.user.id]: 'member', [ai.id]: 'member', [leadAi.id]: 'member' });
  const [worker, leadWorker] = await Promise.all([connect(bearer(ai.agentToken!)), connect(bearer(leadAi.agentToken!))]);

  const create = async (who: Human, title: string, params: Record<string, unknown> = {}): Promise<Task> => {
    const response = await write(who.api, `/api/v1/projects/${project.publicId}/tasks`, { title, result: '작업 결과', ...params });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).task as Task;
  };
  const patch = async (api: APIRequestContext, root: string, task: Task, params: Record<string, unknown>): Promise<Task> => {
    const response = await api.patch(`${root}/tasks/${task.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params } });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).task as Task;
  };
  /** 만든 사람이 리뷰로 넘긴 업무. */
  const review = async (who: Human, title: string): Promise<Task> => {
    let task = await create(who, title, { ownerId: who.user.publicId });
    task = await patch(who.api, '/api/v1', task, { status: 'active' });
    for (;;) {
      const { task: now } = (await (await who.api.get(`/api/v1/tasks/${task.id}`)).json()) as { task: Task & { status: string } };
      if (now.status === 'review') return now;
      task = await patch(who.api, '/api/v1', now, { step: 'next' });
    }
  };
  /** AI가 자기 업무를 시작하고, 주면 작업 중 신호와 진행 상황을 남긴다. */
  const work = async (api: APIRequestContext, user: SeededUser, title: string, progress?: Record<string, string>, tool = 'claude-code') => {
    const made = (await (await write(api, `/worker/v1/projects/${project.publicId}/tasks`, { title, ownerId: user.publicId, goal: '목표' })).json()).task as Task;
    const task = await patch(api, '/worker/v1', made, { status: 'active' });
    const session = Buffer.from(randomUUID().replaceAll('-', '').repeat(2), 'hex').toString('base64url');
    const signal = async (kind: string, extra: object = {}) => expect((await api.post('/worker/v1/agent-signals', { data: { session, tool, signal: kind, at: new Date().toISOString(), ...extra } })).status()).toBe(200);
    if (progress !== undefined) {
      await signal('link', { taskId: task.id });
      expect((await write(api, `/worker/v1/tasks/${task.id}/progress`, { done: '', remaining: '', next: '', ...progress })).status()).toBe(201);
    }
    return { ...task, signal };
  };
  const ask = async (api: APIRequestContext, task: Task, question: string, blocking: boolean): Promise<string> => {
    const options = ['처리할 사항', 'AI 작업'].map((option) => ({ name: option, impact: '먼저 보임', reversible: true }));
    const response = await write(api, `/worker/v1/tasks/${task.id}/decision-requests`, { question, background: '대시보드를 만들기 때문', options, recommended: 1, recommendReason: '가장 급함', blocking });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { decisionId: string }).decisionId;
  };
  const document = async (title: string, kind = 'decision') => expect((await write(lead.api, `/api/v1/projects/${project.publicId}/documents`, { kind, title, body: '정한 내용' })).status()).toBe(201);
  const askDocument = async (title: string) => expect((await write(worker, `/worker/v1/projects/${project.publicId}/document-requests`, { kind: 'rule', title, body: '새 내용', reason: '반복돼서' })).status()).toBe(201);
  const requestChange = async (who: Human, task: Task) => expect((await write(who.api, `/api/v1/tasks/${task.id}/change-requests`, { changes: { title: '바꿀 제목' }, note: '사유' })).status()).toBe(201);
  /** 끝난 업무를 바로 넣는다. 완료까지의 흐름은 다른 시험이 확인한다. */
  const done = async (title: string, daysAgo: number) => {
    const task = await create(lead, title);
    await owner.query("update mandu.tasks set status = 'done', closed_at = now() - $2 * interval '1 day' where public_id = $1", [task.id, daysAgo]);
  };
  return { lead, bob, carol, ai, leadAi, worker, leadWorker, project, create, patch, review, work, ask, document, askDocument, requestChange, done };
}
type Team = Awaited<ReturnType<typeof team>>;

const age = (task: Task, minutes: number) => owner.query("update mandu.agent_work w set active_at = active_at - $2 * interval '1 minute', started_at = started_at - $2 * interval '1 minute' where task_id = (select id from mandu.tasks where public_id = $1)", [task.id, minutes]);
/** 프로젝트 시간대의 오늘에서 days일 뒤. */
const day = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + days * 86_400_000));

/** 시안 A와 같은 자료의 양: 처리할 사항 3건, AI 작업 2건, 네 상태의 업무, 완료와 결정 3건씩, 주의 2건. */
async function fillLikeMockup(t: Team) {
  for (const [index, title] of ['프로젝트 규칙과 결정 저장', 'AI의 결정 요청과 답변', '모바일 화면 개선', '업무 화면'].entries()) await t.done(title, index + 1);
  for (const title of ['접속 주소', '색을 줄이기', '대시보드 구성']) await t.document(title);
  const codex = await t.work(t.leadWorker, t.leadAi, 'Codex와 Antigravity 연결', { next: '설치 명령 구현' }, 'codex');
  const github = await t.work(t.leadWorker, t.leadAi, 'GitHub 연동', { remaining: '변경 내용 비교 화면' });
  await github.signal('stop');
  await age(codex, 3);
  await age(github, 12);
  await t.ask(t.leadWorker, codex, '첫 화면에 어떤 정보를 먼저 보여 줄까요?', true);
  await t.review(t.bob, 'AI 작업 과정 자동 기록');
  await t.askDocument('작업 결과 작성 기준');
  await t.create(t.lead, '알림 보내기', { due: day(1) });
  await t.create(t.lead, '검색', { due: day(-2) });
  for (const title of ['팀 화면', '보고서']) await t.create(t.lead, title);
}

async function open(browser: Browser, who: Human, options: Parameters<Browser['newContext']>[0]) {
  const context = await browser.newContext({ baseURL: apiUrl, locale: 'ko-KR', timezoneId: 'Asia/Seoul', ...options });
  await context.addCookies([{ name: SESSION_COOKIE, value: who.user.sessionToken, url: apiUrl }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return { context, page, errors };
}
const path = (t: Team) => `/projects/${t.project.publicId}/dashboard`;
const ready = (page: Page) => expect(page.getByRole('region', { name: '업무', exact: true }).or(page.getByRole('region', { name: 'Tasks', exact: true }))).toBeVisible();

/** 위쪽 줄과 메뉴의 높이에, 화면 안에서 미는 내용의 전체 높이를 더한 것. */
const fullHeight = (page: Page) => page.evaluate("(() => { const main = document.querySelector('main'); return Math.round(main.getBoundingClientRect().top + [...main.children].reduce((sum, el) => { const last = el.lastElementChild.getBoundingClientRect(); return Math.max(sum, last.bottom - main.getBoundingClientRect().top + main.scrollTop + parseFloat(getComputedStyle(el).paddingBottom)); }, 0)); })()") as Promise<number>;

/** 가로로 밀리지 않고, 손가락 기기에서는 화면 안의 누르는 것이 모두 44px 이상이다. */
async function fits(page: Page): Promise<void> {
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(page.viewportSize()!.width);
  expect(await page.evaluate("(() => { const main = document.querySelector('main'); return main.scrollWidth - main.clientWidth; })()")).toBe(0);
  if (page.viewportSize()!.width > 400) return;
  for (const control of await page.getByRole('main').locator('a, button').all()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
}

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  const size = page.viewportSize()!;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.screenshot({ path: `${SHOTS_DIR}/${name}-${size.width}-${theme}.png`, animations: 'disabled' });
    if (size.width > 400) continue;
    await page.setViewportSize({ width: size.width, height: Math.max(size.height, await fullHeight(page)) });
    await page.screenshot({ path: `${SHOTS_DIR}/${name}-${size.width}-${theme}-full.png`, animations: 'disabled' });
    await page.setViewportSize(size);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('처리할 사항은 구성원마다 다르고, 건수와 내용이 내 결정함의 그 프로젝트와 같다', async () => {
  const t = await team();
  const other = await team('다른 프로젝트');
  // 다른 프로젝트에도 처리할 것이 있는 사람이 이 프로젝트의 것만 본다.
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'admin')", [other.project.id, t.lead.user.id]);
  await other.review(other.bob, '다른 프로젝트의 리뷰');
  await other.askDocument('다른 프로젝트의 규칙');

  const mine = await t.work(t.worker, t.ai, '팀원의 AI가 하는 업무');
  const waiting = await t.ask(t.worker, mine, '멈추지 않은 질문', false);
  const stopped = await t.ask(t.worker, mine, '멈춘 질문', true);
  const reviewed = await t.review(t.bob, '팀장이 넘긴 리뷰');
  await t.askDocument('새 규칙');
  const task = await t.create(t.lead, '소유자의 업무', { ownerId: t.lead.user.publicId });
  await t.requestChange(t.carol, task);

  for (const who of [t.lead, t.bob, t.carol]) {
    const { inbox } = await dashboardOf(who, t.project);
    const expected = await inboxOf(who, t.project);
    expect(inbox.total).toBe(expected.length);
    expect(inbox.items).toHaveLength(Math.min(3, expected.length));
    for (const item of inbox.items) expect(expected).toContain(`${item.kind}:${item.id}`);
  }
  // 답변은 AI를 책임지는 사람만 하고, 멈춘 요청이 먼저 온다. 내가 올린 수정 요청은 세지 않는다.
  const carol = (await dashboardOf(t.carol, t.project)).inbox.items;
  expect(carol.slice(0, 2)).toEqual([{ kind: 'decision', id: stopped, title: '멈춘 질문' }, { kind: 'decision', id: waiting, title: '멈추지 않은 질문' }]);
  expect(carol.map((item) => item.kind)).not.toContain('request');
  const lead = (await dashboardOf(t.lead, t.project)).inbox;
  expect(lead.items).toEqual([
    { kind: 'review', id: reviewed.id, title: '팀장이 넘긴 리뷰' },
    { kind: 'document', id: expect.any(String), title: '새 규칙' },
    { kind: 'request', id: task.id, title: '소유자의 업무' },
  ]);
  // 넘긴 사람에게는 자기 리뷰가 나오지 않는다.
  expect((await dashboardOf(t.bob, t.project)).inbox.items.map((item) => item.kind)).not.toContain('review');
});

test('업무는 칸반처럼 상위 업무만 세고, 최근 완료와 결정은 3건, 주의는 이유와 함께 급한 것부터 나온다', async () => {
  const t = await team();
  for (const [index, title] of ['하루 전', '이틀 전', '사흘 전', '나흘 전'].entries()) await t.done(title, index + 1);
  for (const title of ['첫 결정', '둘째 결정', '셋째 결정', '넷째 결정']) await t.document(title);
  await t.document('참고 문서', 'reference');
  await owner.query("update mandu.documents set retired = true, change = 'retire', version = version + 1 where project_id = $1 and title = '넷째 결정'", [t.project.id]);
  const parent = await t.create(t.lead, '상위 업무', { due: day(4) });
  await t.create(t.lead, '하위 업무', { parentId: parent.id, due: day(3) });
  await t.create(t.lead, '늦은 업무', { due: day(-2) });
  await t.create(t.lead, '오늘 마감', { due: day(0) });
  const held = await t.create(t.lead, '보류한 업무');
  expect((await write(t.lead.api, `/api/v1/tasks/${held.id}/hold`, { reason: '요건 확인' }, { expectedVersion: held.version })).status()).toBe(200);
  const blocked = await t.create(t.lead, '기다리는 업무');
  expect((await write(t.lead.api, `/api/v1/tasks/${blocked.id}/predecessors`, { taskId: parent.id }, { expectedVersion: blocked.version })).status()).toBe(200);
  // 취소한 업무와 그 아래에 남은 하위 업무는 주의에 나오지 않는다.
  const dropped = await t.create(t.lead, '취소한 업무', { due: day(-5) });
  await t.create(t.lead, '취소한 업무의 하위 업무', { parentId: dropped.id, due: day(-4) });
  await owner.query("update mandu.tasks set status = 'canceled', closed_at = now() where project_id = $1 and title = '취소한 업무'", [t.project.id]);

  const dashboard = await dashboardOf(t.carol, t.project);
  const cards = (await (await t.carol.api.get(`/api/v1/projects/${t.project.publicId}/tasks`)).json()).tasks as Array<{ parentId: string | null; status: string }>;
  for (const status of ['todo', 'active', 'review', 'done'] as const) expect(dashboard.tasks[status]).toBe(cards.filter((card) => card.parentId === null && card.status === status).length);
  expect(dashboard.tasks).toEqual({ todo: 5, active: 0, review: 0, done: 4 });
  expect(dashboard.recentDone.map((item) => item.title)).toEqual(['하루 전', '이틀 전', '사흘 전']);
  expect(dashboard.recentDecisions.map((item) => item.title)).toEqual(['셋째 결정', '둘째 결정', '첫 결정']);
  expect(dashboard.watch.total).toBe(5);
  expect(dashboard.watch.items.map(({ id: _id, ...item }) => item)).toEqual([
    { title: '늦은 업무', dueIn: -2, onHold: false, waitingOn: 0 },
    { title: '오늘 마감', dueIn: 0, onHold: false, waitingOn: 0 },
    { title: '하위 업무', dueIn: 3, onHold: false, waitingOn: 0 },
    { title: '보류한 업무', dueIn: null, onHold: true, waitingOn: 0 },
    { title: '기다리는 업무', dueIn: null, onHold: false, waitingOn: 1 },
  ]);
});

test('구성원이 아니거나 제외된 사람은 없는 프로젝트와 똑같이 거절되고, 보관한 프로젝트에는 처리할 사항이 없다', async ({ browser }) => {
  const t = await team();
  await t.review(t.bob, '리뷰할 업무');
  const url = `/api/v1/projects/${t.project.publicId}/dashboard`;
  const outsider = await human('바깥 사람');
  const bodyOf = async (who: Human, target: string) => {
    const response = await who.api.get(target);
    const { requestId: _request, messageId: _message, ...body } = (await response.json()) as Record<string, unknown>;
    return { status: response.status(), code: body.code, message: body.message };
  };
  await expectError(await outsider.api.get(url), 403, 'forbidden');
  expect(await bodyOf(outsider, url)).toEqual(await bodyOf(outsider, `/api/v1/projects/${randomUUID()}/dashboard`));
  await expectError(await (await connect({})).get(url), 401, 'unauthenticated');
  expect((await t.carol.api.get(url)).status()).toBe(200);
  await removeMember(owner, t.project.id, t.carol.user.id);
  await expectError(await t.carol.api.get(url), 403, 'forbidden');

  expect((await dashboardOf(t.lead, t.project)).inbox.total).toBe(1);
  const { version } = await projectDetail(t.lead.api, t.project.publicId);
  expect((await write(t.lead.api, `/api/v1/projects/${t.project.publicId}/archive`, {}, { expectedVersion: version })).status()).toBe(200);
  expect(await dashboardOf(t.lead, t.project)).toMatchObject({ inbox: { total: 0, items: [] }, tasks: { review: 1 } });
  const { context, page, errors } = await open(browser, t.lead, PHONE);
  await page.goto(path(t));
  await expect(page.getByRole('main')).toContainText('처리할 사항이 없습니다');
  await expect(page.getByRole('link', { name: /리뷰 1/ })).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

for (const size of [PHONE, DESK]) {
  const width = size.viewport.width;
  test(`${width}px에서 시안과 같은 자료를 보이고, 항목마다 그 화면으로 간다`, async ({ browser }) => {
    test.setTimeout(60_000);
    const t = await team();
    await fillLikeMockup(t);
    const { context, page, errors } = await open(browser, t.lead, size);
    await page.goto(path(t));
    await ready(page);
    const inbox = page.getByRole('region', { name: '처리할 사항 3건' });
    expect((await inbox.getByRole('listitem').allInnerTexts()).map((row) => row.split('\n').filter((line) => line !== ''))).toEqual([['결정', '첫 화면에 어떤 정보를 먼저 보여 줄까요?'], ['리뷰', 'AI 작업 과정 자동 기록'], ['변경', '작업 결과 작성 기준']]);
    const work = page.getByRole('region', { name: 'AI 작업', exact: true }).getByRole('listitem');
    expect((await work.allInnerTexts()).map((row) => row.split('\n').filter((line) => line !== ''))).toEqual([
      ['Codex와 Antigravity 연결', '3분 전', '작업 중, 다음: 설치 명령 구현', 'Codex'],
      ['GitHub 연동', '12분 전', '입력 대기, 남음: 변경 내용 비교 화면', 'Claude Code'],
    ]);
    await expect(page.getByRole('img', { name: '업무 11건 가운데 완료 4건, 리뷰 1건, 진행 2건, 할 일 4건' })).toBeVisible();
    await fits(page);
    if (width === 390) {
      const height = await fullHeight(page);
      test.info().annotations.push({ type: 'height', description: String(height) });
      console.log(`대시보드의 높이(390px, 시안의 자료 양): ${height}px`);
      expect(height).toBeLessThanOrEqual(800);
    }
    await shots(page, 'mockup');

    const tabs = page.getByRole('tablist');
    await expect(tabs.getByRole('tab')).toHaveText(['최근 완료', '최근 결정', '주의2']);
    const rows = page.getByRole('tabpanel').getByRole('listitem');
    await expect(rows).toHaveText([/^프로젝트 규칙과 결정 저장\d+월 \d+일$/, /^AI의 결정 요청과 답변/, /^모바일 화면 개선/]);
    await tabs.getByRole('tab', { name: '주의' }).click();
    await expect(rows).toHaveText(['검색2일 지연', '알림 보내기내일 마감']);
    await shots(page, 'mockup-watch');
    // 화살표로도 옮긴다.
    await page.keyboard.press('ArrowLeft');
    await expect(rows).toHaveText([/^대시보드 구성/, /^색을 줄이기/, /^접속 주소/]);

    const goes = async (name: string | RegExp, url: RegExp) => {
      await page.getByRole('main').getByRole('link', { name }).click();
      await expect(page).toHaveURL(url);
      await page.goBack();
      await ready(page);
    };
    await goes(/첫 화면에 어떤 정보를/, /\/decisions\/[0-9a-f-]{36}$/);
    await goes(/^리뷰 ?AI 작업 과정/, /\/tasks\/[0-9a-f-]{36}$/);
    await goes(/작업 결과 작성 기준/, /\/document-requests\/[0-9a-f-]{36}$/);
    await goes(/GitHub 연동/, /\/tasks\/[0-9a-f-]{36}$/);
    await goes('최근 완료 모두 보기', /\/list\?status=done$/);
    await page.getByRole('main').getByRole('link', { name: /^리뷰 ?1$/ }).click();
    await expect(page).toHaveURL(width === 390 ? /\?col=review$/ : /\/list\?status=review$/);
    await expect(page.getByRole('main')).toContainText('AI 작업 과정 자동 기록');
    await expect(page.getByRole('main')).not.toContainText('팀 화면');
    expect(errors).toEqual([]);
    await context.close();
  });
}

test('자료가 많으면 3건까지 보이고, 나머지는 결정함으로 가거나 눌러서 편다. 긴 제목은 한 줄에서 줄인다', async ({ browser }) => {
  test.setTimeout(90_000);
  const t = await team();
  const long = '제목이 아주 길어서 휴대전화의 한 줄에 다 들어가지 않는 업무는 뒤를 줄여서 보이고 전체는 누른 뒤에 읽는다';
  await fillLikeMockup(t);
  for (const index of [1, 2]) await t.review(t.bob, `${long} ${index}`);
  for (const index of [1, 2, 3]) await t.work(t.leadWorker, t.leadAi, `${long} ${index}`, { next: `${long}\n${long}` }, 'antigravity');
  const stuck = await t.work(t.leadWorker, t.leadAi, '멈춘 작업', { remaining: '전체 시험' });
  await age(stuck, 125);
  const old = await t.work(t.leadWorker, t.leadAi, '오래된 대화', { next: '교체' }, 'antigravity');
  await old.signal('stop');
  await age(old, 180);
  for (const index of [1, 2, 3]) await t.create(t.lead, `${long} ${index}`, { due: day(index) });
  for (const size of [PHONE, DESK]) {
    const { context, page, errors } = await open(browser, t.lead, size);
    await page.goto(path(t));
    const inbox = page.getByRole('region', { name: '처리할 사항 5건' });
    await expect(inbox.getByRole('listitem')).toHaveCount(4);
    const work = page.getByRole('region', { name: 'AI 작업', exact: true });
    await expect(work.getByRole('listitem')).toHaveCount(3);
    await expect(work.getByRole('listitem').first()).toContainText('확인 필요, 남음: 전체 시험');
    await fits(page);
    await shots(page, 'many');
    await work.getByRole('button', { name: '4건 더 보기' }).click();
    await expect(work.getByRole('listitem')).toHaveCount(7);
    await expect(work.getByRole('listitem').filter({ hasText: '오래된 대화' })).toContainText('입력 대기(종료 여부 알 수 없음)');
    await page.getByRole('tab', { name: '주의' }).click();
    const rows = page.getByRole('tabpanel').getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: '주의 모두 보기' }).click();
    await expect(rows).toHaveCount(5);
    // 줄인 제목의 전체는 title에도 있다.
    await expect(rows.last().getByTitle(`${long} 3`, { exact: true })).toBeVisible();
    await fits(page);
    await shots(page, 'many-open');
    await inbox.getByRole('link', { name: '내 결정함에서 2건 더 보기' }).click();
    await expect(page).toHaveURL(/\/decisions$/);
    expect(errors).toEqual([]);
    await context.close();
  }
});

test('빈 프로젝트에는 빈 자리를 만들지 않고, 처리할 사항이 없으면 한 줄로 줄인다. 영어로도 보인다', async ({ browser }) => {
  const [t, empty] = [await team(), await team('빈 프로젝트')];
  await fillLikeMockup(t);
  for (const size of [PHONE, DESK]) {
    const { context, page, errors } = await open(browser, empty.lead, size);
    await page.goto(path(empty));
    await expect(page.getByRole('main')).toContainText('등록한 업무가 없습니다');
    await expect(page.getByRole('main')).toContainText('처리할 사항이 없습니다');
    await expect(page.getByRole('main').getByRole('region')).toHaveCount(1);
    await expect(page.getByRole('tablist')).toHaveCount(0);
    await fits(page);
    await shots(page, 'empty');
    expect(errors).toEqual([]);
    await context.close();
    // 시안의 자료에서 이 사람(팀원)이 처리할 것은 팀장이 넘긴 리뷰를 뺀 나머지라 없다.
    const quiet = await open(browser, t.carol, size);
    await owner.query("update mandu.memberships set role = 'member' where project_id = $1 and user_id = $2", [t.project.id, t.carol.user.id]);
    await owner.query("update mandu.tasks set submitted_by = $2 where project_id = $1 and status = 'review'", [t.project.id, t.carol.user.id]);
    await quiet.page.goto(path(t));
    await expect(quiet.page.getByRole('main')).toContainText('처리할 사항이 없습니다');
    await shots(quiet.page, 'none');
    await quiet.context.close();
    const english = await open(browser, t.lead, { ...size, locale: 'en-US' });
    await english.page.goto(path(t));
    await expect(english.page.getByRole('region', { name: /waiting on you$/ })).toContainText('Decide');
    await expect(english.page.getByRole('region', { name: 'AI work' })).toContainText('Working, next: 설치 명령 구현');
    await expect(english.page.getByRole('tab')).toHaveText(['Done', 'Decisions', 'At risk2']);
    await fits(english.page);
    await shots(english.page, 'english');
    await english.context.close();
  }
});

test('한쪽을 읽지 못해도 다른 쪽은 보이고, 다시 시도하면 채워진다', async ({ browser }) => {
  const t = await team();
  await fillLikeMockup(t);
  const { context, page } = await open(browser, t.lead, PHONE);
  await page.route('**/dashboard', (route) => (route.request().resourceType() === 'document' ? route.fallback() : route.abort()));
  await page.goto(path(t));
  const main = page.getByRole('main');
  await expect(main.getByRole('region', { name: 'AI 작업', exact: true })).toContainText('GitHub 연동');
  await expect(main.getByRole('alert')).toContainText('불러오지 못했습니다');
  await page.unroute('**/dashboard');
  await main.getByRole('button', { name: '다시 시도' }).click();
  await expect(main.getByRole('region', { name: '처리할 사항 3건' })).toBeVisible();

  await page.route('**/agent-work', (route) => route.abort());
  await page.reload();
  await expect(main.getByRole('region', { name: '처리할 사항 3건' })).toBeVisible();
  await expect(main.getByRole('alert')).toContainText('불러오지 못했습니다');
  await expect(main.getByRole('tab')).toHaveCount(3);
  await context.close();
});
