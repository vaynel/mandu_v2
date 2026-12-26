import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type Browser, type BrowserContext, expect, type Page, request, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { write } from './http.js';

/* 문서 화면: Wiki의 목록과 등록, 변경 요청의 비교와 승인, 내 설정의 공통 규칙, 답변하며 결정 기록에 등록.
   권한과 한도의 판단은 documents.spec.ts가 확인하고, 여기서는 화면이 그 값을 보이고 적던 글을 지키는지 본다. */

const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1280, height: 900 } };
let owner: Pool;
test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
});
test.afterAll(() => owner.end());

interface Person {
  user: SeededUser;
  api: APIRequestContext;
}
const login = async (label: string): Promise<Person> => {
  const user = await addSignedInUser(owner, label, secret);
  return { user, api: await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } }) };
};
async function seed() {
  const [lead, carol] = await Promise.all([login('JaeHyun Kim'), login('캐럴')]);
  const user = await addSignedInAgent(owner, 'Claude', secret, lead.user.id);
  const ai: Person = { user, api: await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(user.agentToken!) }) };
  const project = await addProject(owner, `만두 개발 ${randomUUID().slice(0, 8)}`, lead.user.id, { [carol.user.id]: 'member', [user.id]: 'member' });
  const add = async (kind: string, title: string, body: string) => {
    const response = await write(lead.api, `/api/v1/projects/${project.publicId}/documents`, { kind, title, body });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).document as { id: string; version: number };
  };
  return { lead, carol, ai, project, add, dispose: () => Promise.all([lead, carol, ai].map((who) => who.api.dispose())) };
}
async function open(browser: Browser, who: Person, options: Parameters<Browser['newContext']>[0]): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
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
/** 화면이 가로로 밀리지 않고, 손가락 기기에서는 화면 안의 단추와 입력이 44px 이상인지. */
async function fits(page: Page): Promise<void> {
  const width = page.viewportSize()!.width;
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
  expect(await page.evaluate("(() => { const main = document.querySelector('main'); return main.scrollWidth - main.clientWidth; })()")).toBe(0);
  if (width > 400) return;
  for (const control of await page.getByRole('main').locator('button, input:not([type=checkbox]):not([type=radio]), select, textarea, a.inline-flex').all()) {
    if (await control.isVisible()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
  }
}
/** 단추가 화면 아래에 붙어 있는지. */
async function atBottom(page: Page, name: string): Promise<void> {
  const box = (await page.getByRole('group', { name }).boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(page.viewportSize()!.height);
}

/** 그림을 남길 폴더. 사람이 눈으로 확인할 때만 준다. */
const SHOTS_DIR = process.env.MANDU_SHOTS_DIR;
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(0, { timeout: 10_000 });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.screenshot({ path: `${SHOTS_DIR}/${name}-${page.viewportSize()!.width}-${theme}.png`, animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

for (const size of [PHONE, DESK]) {
  test(`${size.viewport.width}px에서 규칙을 등록하고, AI의 변경 요청을 비교해 승인하고, 이전 내용을 복원하고 폐지한다`, async ({ browser }) => {
    test.setTimeout(90_000);
    const t = await seed();
    const { page, errors, context } = await open(browser, t.lead, size);
    const wiki = `/projects/${t.project.publicId}/wiki`;
    await page.goto(wiki);
    const rules = page.getByRole('region', { name: '작업 규칙' });
    await expect(rules).toContainText('AI가 항상 지킬 기준입니다');
    await page.getByRole('link', { name: '문서 등록' }).click();

    // 등록: 비어 있으면 저장할 수 없고, 한도를 넘으면 까닭을 보인다.
    const save = page.getByRole('button', { name: '등록', exact: true });
    await expect(save).toBeDisabled();
    await page.getByLabel('제목').fill('작업 결과 작성 기준');
    await page.getByLabel('내용', { exact: true }).fill('가'.repeat(8000));
    await expect(page.getByRole('alert')).toContainText('한도를 넘어');
    await expect(save).toBeDisabled();
    const lines = ['[작성 기준]', '업무는 번호로 표시한다.', '- 요약을 먼저 쓴다', '- 확인하지 못한 것을 적는다', '<b>꾸밈 없이</b> 쓴다'];
    await page.getByLabel('내용', { exact: true }).fill(lines.join('\n'));
    await expect(page.getByRole('main')).toContainText('/ 8,000자');
    await fits(page);
    if (size === PHONE) await atBottom(page, '문서');
    await shots(page, '3-new');
    await save.click();

    // 문서 화면: 적은 글은 그대로 보이고 HTML로 바뀌지 않는다.
    await expect(page.getByRole('heading', { level: 1, name: '작업 결과 작성 기준' })).toBeVisible();
    const body = page.getByRole('region', { name: '내용', exact: true });
    await expect(body).toContainText('<b>꾸밈 없이</b> 쓴다');
    await expect(page.getByRole('main')).toContainText(`${t.lead.user.displayName}, `);
    const id = page.url().split('/').at(-1)!;

    // AI의 요청이 결정함에 오고, 바뀐 줄만 비교해 승인한다.
    const proposed = [...lines];
    proposed[1] = '업무는 번호 대신 내용을 알 수 있는 이름으로 표시한다.';
    const asked = await t.ai.api.post(`/worker/v1/documents/${id}/requests`, {
      data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { action: 'edit', body: proposed.join('\n'), reason: '업무를 번호로만 표시하면 어떤 업무인지 알기 어렵다는 의견을 반영했습니다.' } },
    });
    expect(asked.status(), await asked.text()).toBe(201);
    await t.add('rule', '승인이 필요한 작업', '배포는 사람이 승인한 뒤에 한다');
    await t.add('decision', '서버 재연결 주기: 180일', '180일마다 다시 연결한다');
    await write(t.ai.api, `/worker/v1/projects/${t.project.publicId}/documents`, { title: '개발 서버 배포 절차', body: '1. 빌드' });
    await write(t.ai.api, `/worker/v1/projects/${t.project.publicId}/document-requests`, { kind: 'decision', title: '인증서 방식 보류', body: '서버가 다섯 대를 넘으면 다시 정한다', reason: '다른 업무에서도 같은 질문이 나옵니다' });
    await page.goto(wiki);
    await expect(rules.getByRole('link').first()).toContainText('변경 요청 1건');
    await expect(page.getByRole('region', { name: '참고 문서' })).toContainText('AI 작성');
    await expect(page.getByRole('region', { name: '새 문서 요청' })).toContainText('인증서 방식 보류');
    await fits(page);
    if (size === PHONE) await atBottom(page, '문서');
    await shots(page, '1-list');

    await page.goto('/decisions');
    await expect(page.getByRole('link', { name: '내 결정함, 2건' })).toBeVisible();
    const inbox = page.getByRole('region', { name: '문서 변경 요청' });
    await expect(inbox.getByRole('link')).toHaveCount(2);
    await fits(page);
    await shots(page, '6-inbox');
    await inbox.getByRole('link', { name: /작업 결과 작성 기준/ }).click();
    const changes = page.getByRole('region', { name: '변경 내용' });
    await expect(changes.locator('del')).toHaveText('-업무는 번호로 표시한다.');
    await expect(changes.locator('ins')).toHaveText('+업무는 번호 대신 내용을 알 수 있는 이름으로 표시한다.');
    for (const part of ['변경 전', '변경 후', '2번째 줄']) await expect(changes).toContainText(part);
    await expect(changes).not.toContainText('요약을 먼저 쓴다');
    await expect(page.getByRole('region', { name: '적용 범위' })).toContainText('이 프로젝트의 모든 AI');
    await fits(page);
    if (size === PHONE) await atBottom(page, '결정');
    await shots(page, '4-request');
    await page.getByRole('button', { name: '승인', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('승인했습니다');
    await expect(page.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '내 결정함, 1건' })).toBeVisible();

    // 변경 이력에서 이전 내용을 보고 복원한다.
    await page.getByRole('link', { name: '현재 문서 보기' }).click();
    await expect(body).toContainText('번호 대신 내용을 알 수 있는');
    const history = page.getByRole('region', { name: '변경 이력' });
    await expect(history.getByRole('listitem').first()).toContainText('Claude');
    await fits(page);
    await shots(page, '2-document');
    await history.getByRole('button', { name: /내용 보기/ }).click();
    const old = page.getByRole('dialog');
    await expect(old).toContainText('업무는 번호로 표시한다.');
    await expect(old.getByRole('button', { name: '이 내용으로 복원' })).toBeVisible();
    await shots(page, '2-document-old');
    await old.getByRole('button', { name: '이 내용으로 복원' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(body).toContainText('업무는 번호로 표시한다.');
    await expect(history.getByRole('listitem')).toHaveCount(3);

    // 폐지하면 목록의 따로 둔 묶음으로 간다.
    await page.getByRole('button', { name: '폐지' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '폐지' }).click();
    await expect(page.getByRole('note').filter({ hasText: '폐지한 문서입니다' })).toBeVisible();
    await expect(page.getByRole('link', { name: '수정' })).toHaveCount(0);
    await page.goto(wiki);
    await expect(page.getByRole('region', { name: '폐지한 문서' })).toContainText('작업 결과 작성 기준');
    await expect(rules).not.toContainText('작업 결과 작성 기준');
    expect(errors).toEqual([]);
    await context.close();
    await t.dispose();
  });

  test(`${size.viewport.width}px에서 공통 규칙을 내 설정에 등록하고, 결정하면서 프로젝트 결정 기록에 등록한다`, async ({ browser }) => {
    test.setTimeout(60_000);
    const t = await seed();
    const { page, errors, context } = await open(browser, t.lead, size);
    await page.goto('/settings');
    const common = page.getByRole('region', { name: '공통 규칙' });
    await expect(common).toContainText('다른 구성원에게는 보이지 않습니다');
    await common.getByRole('link', { name: '등록' }).click();
    await page.getByLabel('제목').fill('보고 방식');
    await page.getByLabel('내용', { exact: true }).fill('개발 용어 대신 업무 용어로 짧게 보고한다');
    await page.getByRole('button', { name: '등록', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '보고 방식' })).toBeVisible();
    await page.goto('/settings');
    await expect(common.getByRole('link', { name: /보고 방식/ })).toBeVisible();
    await fits(page);
    await common.scrollIntoViewIfNeeded();
    await shots(page, '5-common');

    let task = (await (await write(t.ai.api, `/worker/v1/projects/${t.project.publicId}/tasks`, { title: '둘째 개발 서버 붙이기', ownerId: t.ai.user.publicId })).json()).task;
    task = (await (await t.ai.api.patch(`/worker/v1/tasks/${task.id}`, { data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params: { status: 'active' } } })).json()).task;
    const asked = await write(t.ai.api, `/worker/v1/tasks/${task.id}/decision-requests`, {
      question: '서버 재연결 주기를 며칠로 할까요?',
      background: '주기가 정해져야 만료 기능을 완성할 수 있습니다.',
      options: [
        { name: '180일', impact: '서버마다 1년에 두 번 다시 연결합니다.', reversible: true },
        { name: '90일', impact: '1년에 네 번 다시 연결합니다.', reversible: true },
      ],
      recommended: 1,
      recommendReason: '부담이 작습니다',
      blocking: true,
    });
    const { decisionId } = await asked.json();
    await page.goto(`/decisions/${decisionId}`);
    // 기본은 선택하지 않음이다. 고르면 질문과 고른 답이 제목과 내용에 미리 적힌다.
    const record = page.getByRole('checkbox', { name: /프로젝트 결정 기록에 등록/ });
    await expect(record).not.toBeChecked();
    await expect(page.getByLabel('결정 내용')).toHaveCount(0);
    await page.getByRole('radio', { name: /^180일/ }).check();
    await record.check();
    await expect(page.getByLabel('제목')).toHaveValue('서버 재연결 주기를 며칠로 할까요?');
    await expect(page.getByLabel('결정 내용')).toHaveValue('결정: 180일');
    await page.getByLabel('제목').fill('서버 재연결 주기: 180일');
    await fits(page);
    await record.scrollIntoViewIfNeeded();
    await shots(page, '7-decision');
    await page.getByRole('main').evaluate((main) => main.scrollTo(0, main.scrollHeight));
    await shots(page, '7-decision-bottom');
    await page.getByRole('button', { name: '180일로 결정' }).click();
    await expect(page.getByRole('status')).toContainText('결정 기록에 등록했습니다');
    await page.getByRole('link', { name: '서버 재연결 주기: 180일' }).click();
    await expect(page.getByRole('region', { name: '내용', exact: true })).toContainText('결정: 180일');
    await expect(page.getByRole('main')).toContainText('결정 요청에서 등록');
    expect(errors).toEqual([]);
    await context.close();
    await t.dispose();
  });
}

test('저장하지 못하거나 그사이 문서가 바뀌어도 적던 글은 남고, 무엇이 바뀌었는지 본 뒤 저장한다', async ({ browser }) => {
  const t = await seed();
  const rule = await t.add('rule', '규칙', '첫 줄\n둘째 줄');
  const { page, context } = await open(browser, t.lead, PHONE);
  await page.goto(`/projects/${t.project.publicId}/wiki/${rule.id}/edit`);
  const field = page.getByLabel('내용', { exact: true });
  await field.fill('첫 줄\n내가 적던 글');
  const save = page.getByRole('group', { name: '문서' }).getByRole('button');
  await page.route('**/api/v1/documents/**', (route) => route.abort());
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: '서버에 연결하지 못했습니다' })).toBeVisible();
  await expect(field).toHaveValue('첫 줄\n내가 적던 글');
  await page.unroute('**/api/v1/documents/**');

  const other = await t.lead.api.patch(`/api/v1/documents/${rule.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { title: '규칙', body: '남이 고친 첫 줄\n둘째 줄' } } });
  expect(other.status()).toBe(200);
  await save.click();
  const moved = page.getByRole('region', { name: '그사이 변경된 내용' });
  await expect(moved.locator('ins')).toContainText('남이 고친 첫 줄');
  await expect(field).toHaveValue('첫 줄\n내가 적던 글');
  await fits(page);
  await shots(page, '3-edit-conflict');
  await expect(save).toHaveText('내 내용으로 저장');
  await save.click();
  await expect(page.getByRole('region', { name: '내용', exact: true })).toContainText('내가 적던 글');
  await context.close();
  await t.dispose();
});

test('반려는 사유를 적어야 하고 보내지 못해도 사유가 남으며, 원문이 바뀐 요청은 승인할 수 없다. 팀원에게는 읽는 화면이다', async ({ browser }) => {
  test.setTimeout(60_000);
  const t = await seed();
  const rule = await t.add('rule', '규칙', '처음 내용');
  const asked = await t.ai.api.post(`/worker/v1/documents/${rule.id}/requests`, { data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { action: 'edit', body: 'AI의 내용', reason: '사유' } } });
  const { requestId } = await asked.json();
  const member = await open(browser, t.carol, DESK);
  await member.page.goto(`/document-requests/${requestId}`);
  await expect(member.page.getByRole('note').filter({ hasText: '승인을 기다리는 요청입니다' })).toBeVisible();
  await expect(member.page.getByRole('button', { name: /승인|반려/ })).toHaveCount(0);
  await member.page.goto(`/projects/${t.project.publicId}/wiki`);
  await expect(member.page.getByRole('region', { name: '작업 규칙' })).toContainText('규칙');
  await expect(member.page.getByRole('link', { name: '문서 등록' })).toHaveCount(0);
  await member.page.goto(`/projects/${t.project.publicId}/wiki/new`);
  await expect(member.page.getByRole('note')).toContainText('소유자와 팀장만');
  await member.page.goto(`/projects/${t.project.publicId}/wiki/${rule.id}`);
  await expect(member.page.getByRole('heading', { level: 1, name: '규칙' })).toBeVisible();
  await expect(member.page.getByRole('button', { name: '폐지' })).toHaveCount(0);

  await t.lead.api.patch(`/api/v1/documents/${rule.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { title: '규칙', body: '사람이 바꾼 내용' } } });
  const { page, context } = await open(browser, t.lead, PHONE);
  await page.goto(`/document-requests/${requestId}`);
  await expect(page.getByRole('note').filter({ hasText: '원문이 변경되어 승인할 수 없습니다' })).toBeVisible();
  await expect(page.getByRole('button', { name: '승인', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '반려' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '반려' })).toBeDisabled();
  await dialog.getByLabel('반려 사유').fill('최신 내용으로 다시 요청해 주세요');
  await shots(page, '4-reject');
  await page.route('**/api/v1/document-requests/**', (route) => route.abort());
  await dialog.getByRole('button', { name: '반려' }).click();
  await expect(dialog.getByRole('button', { name: '반려' })).toBeEnabled();
  await expect(dialog.getByLabel('반려 사유')).toHaveValue('최신 내용으로 다시 요청해 주세요');
  await page.unroute('**/api/v1/document-requests/**');
  await dialog.getByRole('button', { name: '반려' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '반려' })).toContainText('최신 내용으로 다시 요청해 주세요');
  // 긴 이전 내용도 창 안에서 밀어 끝의 단추까지 닿는다.
  const long = await t.add('reference', '긴 문서', Array.from({ length: 90 }, (_, n) => `${n + 1}번째 문장`).join('\n\n'));
  await t.lead.api.patch(`/api/v1/documents/${long.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { title: '긴 문서', body: '짧게 줄임' } } });
  await page.goto(`/projects/${t.project.publicId}/wiki/${long.id}`);
  await page.getByRole('button', { name: /내용 보기/ }).click();
  await expect(dialog).toContainText('90번째 문장');
  expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(844);
  await dialog.getByRole('button', { name: '이 내용으로 복원' }).tap();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 영어로도 열리고 가로로 밀리지 않는다.
  await page.evaluate("localStorage.setItem('mandu-lang', 'en')");
  for (const path of [`/projects/${t.project.publicId}/wiki`, `/projects/${t.project.publicId}/wiki/${rule.id}`, `/projects/${t.project.publicId}/wiki/new`, `/document-requests/${requestId}`, '/settings/rules/new']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await fits(page);
  }
  await Promise.all([context.close(), member.context.close()]);
  await t.dispose();
});

test('고치는 동안 문서가 폐지되거나 권한을 잃거나, 반려 사유를 적는 동안 요청이 처리돼도 적던 글은 남고 저장만 막힌다', async ({ browser }) => {
  test.setTimeout(60_000);
  const t = await seed();
  await owner.query("update mandu.memberships set role = 'admin' where project_id = $1 and user_id = $2", [t.project.id, t.carol.user.id]);
  const { page, context } = await open(browser, t.carol, PHONE);
  const field = page.getByLabel('내용', { exact: true });
  const save = page.getByRole('group', { name: '문서' }).getByRole('button');
  const edit = async (title: string) => {
    const doc = await t.add('rule', title, '처음 내용');
    await page.goto(`/projects/${t.project.publicId}/wiki/${doc.id}/edit`);
    await field.fill('적던 글');
    return doc;
  };
  const kept = async (note: string) => {
    await save.click();
    await expect(page.getByRole('alert')).toContainText(note);
    await expect(field).toHaveValue('적던 글');
    await expect(save).toBeDisabled();
  };
  const retired = await edit('폐지될 규칙');
  expect((await write(t.lead.api, `/api/v1/documents/${retired.id}/retire`, {}, { expectedVersion: 1 })).status()).toBe(200);
  await kept('폐지되어 저장할 수 없습니다');
  await fits(page);
  await shots(page, '3-edit-retired');

  // 반려 사유를 적는 동안 다른 사람이 승인하면 창과 글이 남는다.
  const rule = await t.add('rule', '규칙', '내용');
  const asked = await t.ai.api.post(`/worker/v1/documents/${rule.id}/requests`, { data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { action: 'edit', body: '내용\u00a0', title: '규\u00a0칙', reason: '사유' } } });
  const { requestId } = await asked.json();
  await page.goto(`/document-requests/${requestId}`);
  await page.getByRole('button', { name: '반려' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('반려 사유').fill('적던 사유');
  expect((await write(t.lead.api, `/api/v1/document-requests/${requestId}/approve`)).status()).toBe(200);
  await dialog.getByRole('button', { name: '반려' }).click();
  await expect(dialog.getByRole('alert')).toContainText('이미 처리됐거나');
  await expect(dialog.getByLabel('반려 사유')).toHaveValue('적던 사유');

  // 팀원으로 바뀌거나 프로젝트에서 빠져도 같다.
  await edit('역할이 바뀔 규칙');
  await owner.query("update mandu.memberships set role = 'member' where project_id = $1 and user_id = $2", [t.project.id, t.carol.user.id]);
  await kept('권한이 없어졌습니다');
  await owner.query("update mandu.memberships set role = 'admin' where project_id = $1 and user_id = $2", [t.project.id, t.carol.user.id]);
  await edit('구성원에서 빠질 규칙');
  await owner.query("update mandu.memberships set state = 'removed' where project_id = $1 and user_id = $2", [t.project.id, t.carol.user.id]);
  await kept('권한이 없어졌습니다');
  await context.close();
  await t.dispose();
});

test('눈에 같아 보이는 변경은 글로 알리고, 적는 동안 보이지 않는 문자가 빠지며, 예전에 저장된 질문으로도 결정 기록에 등록된다', async ({ browser }) => {
  const t = await seed();
  const rule = await t.add('rule', '규칙', '첫 줄\n둘째 줄');
  const asked = await t.ai.api.post(`/worker/v1/documents/${rule.id}/requests`, { data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { action: 'edit', body: '첫 줄\n둘째\u00a0줄', reason: '사유' } } });
  const { requestId } = await asked.json();
  const { page, context } = await open(browser, t.lead, PHONE);
  await page.goto(`/document-requests/${requestId}`);
  await expect(page.getByRole('note').filter({ hasText: '눈에는 같아 보이지만' })).toContainText('2번째 줄');
  await shots(page, '4-request-look');
  await page.goto(`/projects/${t.project.publicId}/wiki/new`);
  await page.getByLabel('제목').fill('규칙\u202e 이름');
  await expect(page.getByLabel('제목')).toHaveValue('규칙 이름');

  // 024만 있던 때에 저장된 요청처럼, 질문과 선택지에 방향을 바꾸는 문자를 직접 넣는다.
  const task = await (await write(t.ai.api, `/worker/v1/projects/${t.project.publicId}/tasks`, { title: '업무', ownerId: t.ai.user.publicId })).json();
  const { rows } = await owner.query<{ public_id: string }>(
    `insert into mandu.decision_requests (task_id, requested_by, question, background, options, recommended, recommend_reason, blocking)
     select k.id, $2, $3, '배경', $4, 1, '사유', false from mandu.tasks k where k.public_id = $1 returning public_id`,
    [task.task.id, t.ai.user.id, '\u2067\u2066주기를\u2069 \u2066정할까요\u2069\u2069', JSON.stringify(['\u2067\u2066180일\u2069\u2069', '90일'].map((name) => ({ name, impact: '영향', reversible: true })))],
  );
  await page.goto(`/decisions/${rows[0]!.public_id}`);
  await page.getByRole('radio').first().check();
  await page.getByRole('checkbox', { name: /프로젝트 결정 기록에 등록/ }).check();
  await expect(page.getByLabel('제목')).toHaveValue('주기를 정할까요');
  await expect(page.getByLabel('결정 내용')).toHaveValue('결정: 180일');
  await page.getByRole('group', { name: '결정', exact: true }).getByRole('button', { name: /결정$/ }).click();
  await expect(page.getByRole('status')).toContainText('결정 기록에 등록했습니다');
  await context.close();
  await t.dispose();
});
