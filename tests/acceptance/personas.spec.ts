import { randomUUID } from 'node:crypto';
import { createPool, type Pool } from '@mandu/db';
import { expect, request, test } from '@playwright/test';
import { apiServerEnv, apiUrl, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, SESSION_COOKIE, type SeededUser } from './fixtures.js';
import { expectError, write } from './http.js';

let db: Pool;
test.beforeAll(() => {
  db = createPool({ ...migratorDb, max: 2 });
});
test.afterAll(() => db.end());
const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const fields = {
  name: '검수 담당',
  role: '변경한 화면과 접근 권한을 검토합니다.',
  approach: '완료 조건마다 재현한 과정과 결과를 남깁니다.',
  decide: '시험 방법과 확인 순서',
  ask: '권한 확대와 외부 공개',
};

async function setup() {
  const owner = await addSignedInUser(db, '김현', secret);
  const member = await addSignedInUser(db, '이지원', secret);
  const agent = await addSignedInAgent(db, '코덱스', secret, owner.id);
  const project = await addProject(db, '만두 개발', owner.id, { [member.id]: 'member', [agent.id]: 'member' });
  return { owner, member, agent, project, path: `/api/v1/projects/${project.publicId}/personas` };
}

test('구성원과 소유자의 권한을 구분하고 거절한 저장은 페르소나와 권한 이력을 바꾸지 않는다', async ({ request: anonymous }) => {
  const { owner, member, agent, project, path } = await setup();
  const browser = (user: SeededUser) => request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } });
  const lead = await browser(owner);
  const editor = await browser(member);
  const outside = await browser(await addSignedInUser(db, '외부', secret));
  const ai = await browser(agent);
  const worker = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(agent.agentToken!) });
  const policy = path + '/permissions';
  const read = path + '?agent=' + agent.publicId;
  const data = { agent: agent.publicId, ...fields };
  const only = { restricted: true, editors: [member.publicId] };
  const v = (expectedVersion: number) => ({ expectedVersion });
  try {
    for (const [who, status, code] of [
      [anonymous, 401, 'unauthenticated'],
      [outside, 403, 'forbidden'],
    ] as const) {
      await expectError(await who.get(read), status, code);
      await expectError(await write(who, path, data, v(1)), status, code);
      await expectError(await write(who, path, { agent: agent.publicId, clear: true }, v(1)), status, code);
      await expectError(await write(who, policy, only, v(1)), status, code);
    }
    await expectError(await write(editor, policy, only, v(1)), 403, 'forbidden');
    await expectError(await write(lead, policy, { ...only, editors: [randomUUID()] }, v(1)), 403, 'forbidden');
    await expectError(await write(lead, path, { ...data, agent: member.publicId }, v(1)), 403, 'forbidden');
    for (const extra of [{ by: owner.publicId }, { name: ' ' }, { role: '숨김\u200b' }, { ask: 'x'.repeat(301) }]) {
      await expectError(await write(editor, path, { ...data, ...extra }, v(1)), 400, 'invalid_request');
    }
    expect(await (await editor.get(read)).json()).toMatchObject({ version: 1, canEdit: true, canConfigure: false, restricted: false, history: [] });
    const first = { ...v(1), operationId: randomUUID() };
    for (let i = 0; i < 2; i++) expect((await write(editor, path, data, first)).status()).toBe(200);
    await expectError(await write(lead, path, data, v(1)), 409, 'version_conflict');
    expect((await write(lead, policy, only, v(2))).status()).toBe(200);
    await expectError(await write(lead, path, data, v(3)), 403, 'forbidden');
    expect((await write(editor, path, { ...data, name: '문서 담당' }, v(3))).status()).toBe(200);
    expect((await write(lead, policy, { ...only, editors: [agent.publicId] }, v(4))).status()).toBe(200);
    await expectError(await write(ai, path, data, v(5)), 400, 'invalid_request');
    await expectError(await write(ai, path, { agent: agent.publicId, clear: true }, v(5)), 400, 'invalid_request');
    await expectError(await write(editor, path, data, v(5)), 403, 'forbidden');
    expect(await (await lead.get(read)).json()).toMatchObject({
      version: 5,
      canEdit: false,
      canConfigure: true,
      history: [
        { version: 4, fields: { name: '문서 담당' } },
        { version: 2, fields, by: { id: member.publicId, kind: 'human' }, at: expect.any(String) },
      ],
    });
    expect(await (await lead.get(path)).json()).toMatchObject({
      history: [
        { restricted: true, editors: [{ id: agent.publicId }] },
        { restricted: true, editors: [{ id: member.publicId }] },
      ],
    });
    await removeMember(db, project.id, agent.id);
    await db.query("update mandu.memberships set state = 'active' where project_id=$1 and user_id=$2", [project.id, agent.id]);
    await expectError(await write(worker, path.replace('/api/', '/worker/'), data, v(5)), 403, 'forbidden');
    expect((await write(lead, policy, { restricted: false, editors: [] }, v(5))).status()).toBe(200);
    expect((await write(lead, `/api/v1/projects/${project.publicId}/archive`, {}, v(6))).status()).toBe(200);
    await expectError(await write(lead, path, data, v(7)), 403, 'forbidden');
    await expectError(await write(lead, path, { agent: agent.publicId, clear: true }, v(7)), 403, 'forbidden');
    await expectError(await write(lead, policy, only, v(7)), 403, 'forbidden');
    expect(await (await lead.get(read)).json()).toMatchObject({ version: 7, canEdit: false, canConfigure: false, restricted: false });
    expect(
      (await db.query('select version from mandu.persona_revisions where project_id=$1 order by version', [project.id])).rows.map((r) =>
        Number(r.version),
      ),
    ).toEqual([2, 3, 4, 5, 6]);
  } finally {
    await Promise.all([lead, editor, outside, ai, worker].map((context) => context.dispose()));
  }
});

test('지정된 편집자만 해제하고 이력에 한 번 남기며, 다시 지정하면 새 내용만 현재 역할이 된다', async () => {
  const { owner, member, agent, path } = await setup();
  const browser = (user: SeededUser) => request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } });
  const lead = await browser(owner);
  const editor = await browser(member);
  const viewer = await browser(agent);
  const read = async () => (await editor.get(path + '?agent=' + agent.publicId)).json();
  const clear = { agent: agent.publicId, clear: true };
  const set = { agent: agent.publicId, ...fields };
  try {
    await expectError(await write(editor, path, clear, { expectedVersion: 1 }), 400, 'invalid_request');
    expect((await write(lead, path, set, { expectedVersion: 1 })).status()).toBe(200);
    expect((await write(lead, path + '/permissions', { restricted: true, editors: [member.publicId] }, { expectedVersion: 2 })).status()).toBe(200);
    expect(await (await viewer.get(path)).json()).toMatchObject({
      canConfigure: false, restricted: true, history: [{ version: 3, editors: [{ id: member.publicId }] }],
    });
    const before = await read();
    const ownHistory = async () => (await (await viewer.get(path + '?agent=' + agent.publicId)).json()).history;
    expect(await ownHistory()).toEqual(before.history);
    await expectError(await write(lead, path, clear, { expectedVersion: 3 }), 403, 'forbidden');
    await expectError(await write(editor, path, clear, { expectedVersion: 2 }), 409, 'version_conflict');
    for (const invalid of [{ agent: agent.publicId }, { ...clear, clear: false }, { ...set, clear: true }]) {
      await expectError(await write(editor, path, invalid, { expectedVersion: 3 }), 400, 'invalid_request');
    }
    expect(await read()).toEqual(before);
    const operation = { expectedVersion: 3, operationId: randomUUID() };
    for (let i = 0; i < 2; i++) expect((await write(editor, path, clear, operation)).status()).toBe(200);
    const cleared = await read();
    expect(await ownHistory()).toEqual(cleared.history);
    expect(cleared).toMatchObject({ version: 4, history: [
      { version: 4, fields: null, restricted: null, editors: null, by: { id: member.publicId }, at: expect.any(String) },
      { version: 2, fields },
    ] });
    await expectError(await write(editor, path, clear, { expectedVersion: 4 }), 400, 'invalid_request');
    expect(await read()).toEqual(cleared);
    expect((await write(editor, path, { ...set, name: '기획 담당' }, { expectedVersion: 4 })).status()).toBe(200);
    expect((await read()).history).toMatchObject([{ fields: { name: '기획 담당' } }, ...cleared.history]);
  } finally {
    await Promise.all([lead, editor, viewer].map((context) => context.dispose()));
  }
});

for (const device of ['phone', 'desktop']) {
  test(`${device} 팀 화면에서 페르소나와 권한을 지정하고 이전 내용을 확인한다`, async ({ browser }) => {
    const { owner, member, agent, project } = await setup();
    for (const [user, name] of [
      [owner, '김현'],
      [member, '이지원'],
      [agent, 'Codex'],
    ] as const) {
      await db.query('update mandu.users set display_name=$1 where id=$2', [name, user.id]);
    }
    const phone = device === 'phone';
    const context = await browser.newContext({
      baseURL: apiUrl,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 960 },
      isMobile: phone,
      hasTouch: phone,
    });
    try {
      await context.addCookies([{ name: SESSION_COOKIE, value: owner.sessionToken, url: apiUrl }]);
      const page = await context.newPage();
      const shot = async (mode: string) => {
        await page.evaluate('document.fonts.ready');
        expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        if (process.env.MANDU_PERSONA_SHOTS) {
          await page.mouse.move(0, 0);
          await page.evaluate('document.activeElement?.blur()');
          await page.screenshot({ path: `${process.env.MANDU_PERSONA_SHOTS}/${device}-${mode}.png`, fullPage: true });
        }
      };
      await page.goto(`/projects/${project.publicId}/team`);
      await expect(page.getByLabel('AI 팀원', { exact: true })).toHaveValue(agent.publicId);
      const clear = page.getByRole('button', { name: '지정 해제', exact: true });
      await expect(clear).toHaveCount(0);
      for (const [key, value] of Object.entries(fields)) await page.locator('#persona-' + key).fill(value);
      const save = page.getByRole('button', { name: '페르소나 저장' });
      await save.click();
      await expect(page.getByText('버전 2', { exact: true })).toBeVisible();
      await page.getByLabel('페르소나 이름').fill('화면 검수 담당');
      await save.click();
      await expect(page.getByText('버전 3', { exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByLabel('페르소나 이름')).toHaveValue('화면 검수 담당');
      await shot('persona');
      if (phone) {
        await save.scrollIntoViewIfNeeded();
        await shot('save');
      }
      await page.getByRole('button', { name: '내용 보기' }).last().click();
      await expect(page.getByRole('dialog').getByText('검수 담당', { exact: true })).toBeVisible();
      await shot('history');
      await page.keyboard.press('Escape');
      await clear.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Codex');
      await shot('confirm');
      await dialog.getByRole('button', { name: '취소' }).click();
      await expect(page.getByLabel('페르소나 이름')).toHaveValue('화면 검수 담당');
      await page.getByLabel('페르소나 이름').fill('');
      await clear.click();
      await dialog.getByRole('button', { name: '지정 해제' }).click();
      await expect(page.getByText('버전 4', { exact: true })).toBeVisible();
      await page.reload();
      const cleared = page.getByText('지정 해제', { exact: true });
      await expect(cleared).toBeVisible();
      await expect(clear).toHaveCount(0);
      for (const key of Object.keys(fields)) await expect(page.locator('#persona-' + key)).toHaveValue('');
      await cleared.scrollIntoViewIfNeeded();
      await shot('cleared');
      await page.getByRole('button', { name: '내용 보기' }).first().click();
      await expect(dialog.getByText('화면 검수 담당', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      for (const [key, value] of Object.entries(fields)) await page.locator('#persona-' + key).fill(value);
      await save.click();
      await expect(page.getByText('버전 5', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: '페르소나 설정 권한' }).click();
      const policy = page.getByRole('combobox', { name: /고칠 수 있는 구성원/ });
      await policy.selectOption('selected');
      await page.getByRole('checkbox', { name: /이지원/ }).check();
      await page.getByRole('checkbox', { name: /Codex/ }).check();
      await policy.selectOption('all');
      await policy.selectOption('selected');
      await expect(page.getByRole('checkbox', { name: /이지원/ })).toBeChecked();
      await page.getByRole('link', { name: '구성원', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();
      await page.getByRole('button', { name: '권한 저장' }).click();
      await expect(page.getByText('버전 6', { exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByText('읽기 전용', { exact: true })).toBeVisible();
      await expect(save).toHaveCount(0);
      await expect(clear).toHaveCount(0);
      await page.getByRole('tab', { name: '페르소나 설정 권한' }).click();
      await expect(policy).toHaveValue('selected');
      await expect(page.getByRole('checkbox', { name: /Codex/ })).toBeChecked();
      await shot('permissions');
    } finally {
      await context.close();
    }
  });
}

test('다른 창에서 추가하고 지정한 구성원이 오래 열린 팀 화면의 권한 저장에서 빠지지 않는다', async ({ page }) => {
  const { owner, project, path } = await setup();
  const added = await addSignedInAgent(db, '새 팀원', secret, owner.id);
  await page.context().addCookies([{ name: SESSION_COOKIE, value: owner.sessionToken, url: apiUrl }]);
  await page.goto(`/projects/${project.publicId}/team`);
  await expect(page.getByLabel('페르소나 이름')).toBeVisible();
  const other = await page.context().newPage();
  const add = await write(other.request, `/api/v1/projects/${project.publicId}/members/${added.publicId}/add-my-agent`, {}, { expectedVersion: 1 });
  expect(add.status(), await add.text()).toBe(200);
  const change = await write(other.request, path + '/permissions', { restricted: true, editors: [added.publicId] }, { expectedVersion: 2 });
  expect(change.status(), await change.text()).toBe(200);
  await page.getByRole('tab', { name: '페르소나 설정 권한' }).click();
  await expect(page.getByRole('checkbox', { name: /새 팀원/ })).toBeChecked();
  await page.getByRole('button', { name: '권한 저장' }).click();
  await expect(page.getByText('버전 4', { exact: true })).toBeVisible();
  expect(await (await other.request.get(path)).json()).toMatchObject({ editors: [{ id: added.publicId }] });
});

test('토큰 없는 요청, 비구성원과 보관된 프로젝트의 AI 쓰기를 막고 다른 계정의 역할을 보호한다', async ({ request: anonymous }) => {
  const { owner, agent, project, path } = await setup();
  const other = await addSignedInAgent(db, '외부 AI', secret, owner.id);
  const second = await addSignedInAgent(db, '같은 팀 AI', secret, owner.id);
  await addProject(db, '외부', owner.id, { [other.id]: 'member' });
  await db.query("insert into mandu.memberships(project_id,user_id,role) values ($1,$2,'member')", [project.id, second.id]);
  const cookie = (user: SeededUser) => ({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` });
  const signedIn = (headers: Record<string, string>) => request.newContext({ baseURL: apiUrl, extraHTTPHeaders: headers });
  const lead = await signedIn(cookie(owner));
  const viewer = await signedIn(cookie(second));
  const worker = await signedIn(bearer(agent.agentToken!));
  const outside = await signedIn(bearer(other.agentToken!));
  const workerPath = path.replace('/api/', '/worker/');
  const params = { ...fields, agent: agent.publicId };
  try {
    expect((await write(lead, path, params, { expectedVersion: 1 })).status()).toBe(200);
    expect((await write(lead, path + '/permissions', { restricted: true, editors: [agent.publicId] }, { expectedVersion: 2 })).status()).toBe(200);
    const before = await (await lead.get(path + '?agent=' + agent.publicId)).json();
    await expectError(await viewer.get(path + '?agent=' + agent.publicId), 403, 'forbidden');
    const changes = [params, { agent: agent.publicId, clear: true }];
    for (const change of changes) {
      await expectError(await write(anonymous, workerPath, change, { expectedVersion: 3 }), 401, 'unauthenticated');
      await expectError(await write(outside, workerPath, change, { expectedVersion: 3 }), 403, 'forbidden');
      await expectError(await write(worker, workerPath, { ...change, agent: other.publicId }, { expectedVersion: 3 }), 403, 'forbidden');
    }
    expect(await (await lead.get(path + '?agent=' + agent.publicId)).json()).toEqual(before);
    expect((await write(lead, `/api/v1/projects/${project.publicId}/archive`, {}, { expectedVersion: 3 })).status()).toBe(200);
    for (const change of changes) await expectError(await write(worker, workerPath, change, { expectedVersion: 4 }), 403, 'forbidden');
    expect(await (await lead.get(path + '?agent=' + agent.publicId)).json()).toMatchObject({ version: 4, history: before.history });
  } finally {
    await Promise.all([lead, viewer, worker, outside].map((context) => context.dispose()));
  }
});
