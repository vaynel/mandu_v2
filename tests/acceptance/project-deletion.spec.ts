import { randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { createPool, type Pool, withScope } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, issuerUrl, testUserPassword } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, confirmDeletion, SESSION_COOKIE, type SeededUser } from './fixtures.js';
import { createHarness, type Harness, expectError, projectDetail, projectIds, write } from './http.js';
import { markRead, notices } from './notifications.js';

let harness: Harness;
let db: Pool;
let app: Pool;
test.beforeAll(() => {
  harness = createHarness();
  db = harness.owner;
  app = createPool(appDb);
});
const contexts: APIRequestContext[] = [];
const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const pending = '/api/v1/me/project-deletions';
test.afterAll(async () => {
  await Promise.all(contexts.splice(0).map((c) => c.dispose()));
  await Promise.all([app.end(), harness.dispose()]);
});

async function open(user: SeededUser, worker = false) {
  const context = await request.newContext({
    baseURL: apiUrl,
    extraHTTPHeaders: worker ? bearer(user.agentToken!) : { cookie: SESSION_COOKIE + '=' + user.sessionToken },
  });
  contexts.push(context);
  return context;
}

async function team() {
  const person = (name: string) => addSignedInUser(db, name, secret);
  const [owner, admin, member, stranger] = await Promise.all([person('소유자'), person('팀장'), person('팀원'), person('외부인')]);
  const ai = await addSignedInAgent(db, 'AI', secret, member.id);
  const project = await addProject(db, '이전 서비스', owner.id, { [admin.id]: 'admin', [member.id]: 'member', [ai.id]: 'member' });
  const root = '/api/v1/projects/' + project.publicId;
  return {
    project,
    root,
    path: root + '/deletion',
    owner,
    ai,
    stranger,
    lead: await open(owner),
    admin: await open(admin),
    member: await open(member),
    outsider: await open(stranger),
    browser: await open(ai),
    worker: await open(ai, true),
  };
}

async function json(response: APIResponse, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}
const denied = async (response: Promise<APIResponse>) => expectError(await response, 403, 'forbidden');
const undo = (who: APIRequestContext, path: string, expectedVersion = 2) => write(who, path + '/undo', {}, { expectedVersion });
const remove = (who: APIRequestContext, path: string, name: string, expectedVersion = 1, operationId = randomUUID()) =>
  write(who, path, { name }, { expectedVersion, operationId });

test('같은 소유자가 시험 로그인 서버에서 다시 인증한 새 세션으로만 지정한 프로젝트의 삭제를 요청한다', async () => {
  const { context, userId } = await harness.login('alice');
  const project = await addProject(db, '본인 확인', userId);
  const other = await addProject(db, '다른 프로젝트', userId);
  const path = '/api/v1/projects/' + project.publicId + '/deletion';
  const old = await request.newContext({ baseURL: apiUrl, storageState: await context.storageState() });
  contexts.push(old);
  const signBackIn = async (browser: APIRequestContext, username: string) => {
    const start = await browser.get('/auth/login', { params: { reauthProject: project.publicId, returnTo: '/settings' }, maxRedirects: 0 });
    const address = new URL(start.headers().location!);
    expect(address.href.startsWith(issuerUrl + '/')).toBe(true);
    expect(address.searchParams.get('prompt')).toBe('login');
    expect(address.searchParams.get('max_age')).toBe('0');
    const login = await browser.get(address.href);
    const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(await login.text())?.[1];
    expect(action).toBeTruthy();
    const submitted = await browser.post(action!.replaceAll('&amp;', '&'), {
      form: { username, password: testUserPassword, credentialId: '' },
      maxRedirects: 0,
    });
    expect(submitted.status()).toBe(302);
    return browser.get(submitted.headers().location!, { maxRedirects: 0 });
  };
  // Keycloak은 로그인한 브라우저에서 기존 계정을 고정한다. 다른 계정 시험에는 만두 세션만 가져간다.
  const cookies = (await context.storageState()).cookies.filter((cookie) => cookie.name === SESSION_COOKIE);
  const alternate = await request.newContext({ baseURL: apiUrl, storageState: { cookies, origins: [] } });
  contexts.push(alternate);
  await expectError(await signBackIn(alternate, 'bob'), 403, 'forbidden');
  expect((await json(await context.get(path))).impact.reauthUntil).toBeNull();
  const callback = await signBackIn(context, 'alice');
  expect(callback.status(), await callback.text()).toBe(302);
  expect(callback.headers().location).toBe('/settings');
  expect((await json(await context.get(path))).impact.reauthUntil).toEqual(expect.any(String));
  for (const response of [
    await remove(old, path, project.name),
    await remove(context, '/api/v1/projects/' + other.publicId + '/deletion', other.name),
  ]) {
    expect(await json(response, 400)).toMatchObject({ message: 'project.reauth_required' });
  }
  expect(await json(await remove(context, path, project.name))).toEqual({});
  expect(await projectIds(context)).toContain(other.publicId);
  expect(await projectIds(context)).not.toContain(project.publicId);
});

test('소유자 외에는 영향 확인, 삭제 요청과 되돌리기를 거절하고 이름, 본인 확인 기한과 버전을 대조한다', async () => {
  const t = await team();
  const { name } = t.project;
  const anonymous = await harness.newContext();
  await expectError(await anonymous.get(t.path), 401, 'unauthenticated');
  await expectError(await remove(anonymous, t.path, name), 401, 'unauthenticated');
  for (const who of [t.admin, t.member, t.outsider]) {
    await denied(who.get(t.path));
    await denied(remove(who, t.path, name));
  }
  await denied(t.browser.get(t.path));
  expect(await json(await remove(t.browser, t.path, name), 400)).toMatchObject({ message: 'session.read_only' });
  await expectError(await remove(t.worker, t.path, name), 401, 'unauthenticated');
  await expectError(await write(t.lead, t.path, { name, reauthenticated: true }, { expectedVersion: 1 }), 400, 'invalid_request');
  for (const age of [300, -60]) {
    await confirmDeletion(db, t.owner, t.project, age);
    expect(await json(await remove(t.lead, t.path, name), 400)).toMatchObject({ message: 'project.reauth_required' });
  }
  await confirmDeletion(db, t.owner, t.project);
  expect(await json(await remove(t.lead, t.path, name + ' '), 400)).toMatchObject({ message: 'project.name_mismatch' });
  await expectError(await remove(t.lead, t.path, name, 2), 409, 'version_conflict');
  expect(await projectDetail(t.lead, t.project.publicId)).toMatchObject({ state: 'active', version: 1 });
  const operation = randomUUID();
  for (const response of await Promise.all([1, 2].map(() => remove(t.lead, t.path, name, 1, operation)))) {
    expect(await json(response)).toEqual({});
  }
  for (const who of [t.admin, t.member, t.outsider]) {
    expect(await json(await who.get(pending))).toEqual({ projects: [] });
    await denied(undo(who, t.path));
  }
  await denied(write(t.lead, t.root + '/restore', {}, { expectedVersion: 2 }));
  await expectError(await undo(t.lead, t.path, 1), 409, 'version_conflict');
  expect(await json(await t.lead.get(pending))).toMatchObject({ projects: [{ id: t.project.publicId, name, version: 2, priorState: 'active' }] });
  expect(await json(await undo(t.lead, t.path))).toEqual({ version: 3 });
  expect(await json(await remove(t.lead, t.path, name, 3), 400)).toMatchObject({ message: 'project.reauth_required' });
  expect(
    (await db.query('select requested_by,requested_at,undone_by,undone_at from mandu.project_deletions where project_id=$1', [t.project.id])).rows,
  ).toEqual([{ requested_by: t.owner.id, requested_at: expect.any(Date), undone_by: t.owner.id, undone_at: expect.any(Date) }]);
});

test('보관 상태로 되돌리며 30일이 차면 복구만 닫고 차단과 원본을 유지한다', async () => {
  const t = await team();
  await json(await write(t.lead, t.root + '/tasks', { title: '보존할 업무' }), 201);
  await json(await write(t.lead, t.root + '/archive', {}, { expectedVersion: 1 }));
  await confirmDeletion(db, t.owner, t.project);
  await json(await remove(t.lead, t.path, t.project.name, 2));
  await json(await undo(t.lead, t.path, 3));
  expect(await projectDetail(t.lead, t.project.publicId)).toMatchObject({ state: 'archived', version: 4 });
  await confirmDeletion(db, t.owner, t.project);
  await json(await remove(t.lead, t.path, t.project.name, 4));
  await db.query("update mandu.project_deletions set requested_at=now()-interval '720 hours' where project_id=$1 and undone_at is null", [
    t.project.id,
  ]);
  expect(await json(await t.lead.get(pending))).toEqual({ projects: [] });
  await denied(undo(t.lead, t.path, 5));
  await denied(t.lead.get(t.root));
  expect(
    (await db.query('select p.state,k.title from mandu.projects p join mandu.tasks k on k.project_id=p.id where p.id=$1', [t.project.id])).rows,
  ).toEqual([{ state: 'deletion_pending', title: '보존할 업무' }]);
});

test('삭제 요청 직후 기존 주소, 검색, 알림, 결정함, 그림, 초대와 AI 작업을 차단하고 되돌리면 같은 자료가 보인다', async () => {
  const t = await team();
  const { project, lead, admin, member, worker, root } = t;
  const workRoot = '/worker/v1/projects/' + project.publicId;
  const create = () => write(worker, workRoot + '/tasks', { title: '정리할 업무', ownerId: t.ai.publicId, result: '기록' });
  const change = (task: { id: string; version: number }, params: object) =>
    worker.patch('/worker/v1/tasks/' + task.id, { data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params } });
  const working = async () => {
    const created = (await json(await create(), 201)).task;
    const active = (await json(await change(created, { status: 'active' }))).task;
    return (await json(await change(active, { step: 'next' }))).task;
  };
  const task = await working();
  const review = (await json(await change(await working(), { step: 'next' }))).task;
  expect(review.status).toBe('review');
  const taskPath = '/api/v1/tasks/' + task.id;
  const workTask = '/worker/v1/tasks/' + task.id;
  const session = randomBytes(32).toString('base64url');
  const signal = () =>
    worker.post('/worker/v1/agent-signals', {
      data: { session, tool: 'codex', signal: 'link', taskId: task.id, at: new Date().toISOString() },
    });
  expect(await json(await signal())).toMatchObject({ taskId: task.id });
  const activeWork = () => worker.post('/worker/v1/active-work', { data: { session } });
  expect(await json(await activeWork())).toMatchObject({ work: { total: 1 } });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const upload = () => lead.post(taskPath + '/files?name=test.png', { headers: { origin: apiUrl, 'content-type': 'image/png' }, data: png });
  const file = (await json(await upload(), 201)).task.files[0].id;
  const image = '/api/v1/files/' + file;
  const decision = (
    await json(
      await write(worker, workTask + '/decision-requests', {
        question: '언제 정리할까요?',
        background: '자료를 확인합니다.',
        blocking: true,
        recommended: 1,
        recommendReason: '검토할 시간이 있습니다.',
        options: ['내일', '오늘'].map((name) => ({ name, impact: name + ' 확인합니다.', reversible: true })),
      }),
      201,
    )
  ).decisionId;
  const op = randomUUID();
  const document = () => write(admin, root + '/documents', { kind: 'reference', title: '절차', body: '이전 내용' }, { operationId: op });
  const doc = (await json(await document(), 201)).document.id;
  const requestRule = async (title: string) =>
    (await json(await write(worker, workRoot + '/document-requests', { kind: 'rule', title, body: '내용', reason: '검토' }), 201)).requestId;
  const requestId = await requestRule('새 규칙');
  const withdrawn = await requestRule('거둔 규칙');
  const withdrawal = randomUUID();
  const withdraw = () => write(worker, '/worker/v1/document-requests/' + withdrawn + '/withdraw', {}, { operationId: withdrawal });
  expect(await json(await withdraw())).toEqual({ requestId: withdrawn });
  const invite = (await json(await write(lead, root + '/invitations', { accountId: t.stranger.publicId, role: 'member' }), 201)).invitation.id;
  const inbox = async () => json(await member.get('/api/v1/decisions'));
  const count = async () => json(await member.get('/api/v1/decisions/count'));
  const waiting = async () => json(await worker.get('/worker/v1/waiting'));
  const notice = (await notices({ context: member })).find((n) => n.taskId === task.id)!;
  expect(notice).toBeDefined();
  expect(JSON.stringify(await inbox())).toContain(decision);
  expect(JSON.stringify(await waiting())).toContain(decision);
  const before = await json(await member.get(taskPath));
  const impact = (await json(await lead.get(t.path))).impact;
  expect(impact).toEqual({
    name: project.name,
    state: 'active',
    version: 1,
    reauthUntil: null,
    members: 4,
    documents: 1,
    tasks: 2,
    active: 1,
    review: 1,
    unconfirmedRuns: 0,
    repository: { connected: false, name: null },
    ongoing: [
      { id: task.id, title: task.title, status: 'active' },
      { id: review.id, title: review.title, status: 'review' },
    ],
  });
  expect((await json(await lead.get(t.path + '?offset=1'))).impact.ongoing).toEqual(impact.ongoing.slice(1));
  await confirmDeletion(db, t.owner, project);
  await json(await remove(lead, t.path, project.name));
  for (const who of [lead, admin, member, t.browser]) {
    expect(await projectIds(who)).toEqual([]);
    for (const url of [
      root,
      root + '/tasks',
      root + '/dashboard',
      root + '/agent-work',
      root + '/documents',
      root + '/github',
      taskPath,
      taskPath + '/agent-work',
      taskPath + '/inspections',
      taskPath + '/pulls',
      taskPath + '/mock',
      image,
      '/api/v1/documents/' + doc,
      '/api/v1/documents/' + doc + '/versions/1',
      '/api/v1/document-requests/' + requestId,
      '/api/v1/decision-requests/' + decision,
    ]) {
      await test.step(url, () => denied(who.get(url)));
    }
  }
  expect(await notices({ context: member })).toEqual([]);
  expect(await count()).toEqual({ count: 0 });
  expect(JSON.stringify(await inbox())).not.toContain(project.publicId);
  expect(JSON.stringify(await waiting())).not.toContain(project.publicId);
  expect(await json(await activeWork())).toMatchObject({ work: { total: 0, items: [] } });
  expect(await json(await worker.get('/worker/v1/projects'))).toEqual({ projects: [] });
  expect(await json(await t.outsider.get('/api/v1/invitations'))).toEqual({ invitations: [] });
  for (const url of [
    workTask,
    workTask + '/inspections',
    workRoot + '/tasks?query=test&scope=all',
    workRoot + '/members',
    workRoot + '/documents',
    '/worker/v1/documents/' + doc,
  ])
    await denied(worker.get(url));
  await denied(signal());
  await denied(create());
  await denied(change(before.task, { title: '바뀌면 안 됨' }));
  await denied(write(worker, workTask + '/progress', { done: '바뀌면 안 됨', remaining: '', next: '' }));
  await denied(write(worker, '/worker/v1/document-requests/' + requestId + '/withdraw'));
  await denied(write(lead, '/api/v1/document-requests/' + requestId + '/approve'));
  await denied(write(member, '/api/v1/decision-requests/' + decision + '/answer', { option: 1 }, { expectedVersion: 1 }));
  await denied(write(admin, root + '/documents', { kind: 'rule', title: '추가', body: '내용' }));
  await denied(document());
  await denied(withdraw());
  await denied(upload());
  await denied(write(lead, image + '/remove'));
  await denied(markRead({ context: member }, notice.id));
  for (const verb of ['accept', 'decline', 'cancel']) {
    await denied(write(verb === 'cancel' ? lead : t.outsider, '/api/v1/invitations/' + invite + '/' + verb));
  }
  await withScope(app, { userId: t.owner.id }, async (tx) => {
    for (const table of ['projects', 'memberships', 'operations']) {
      const key = table === 'projects' ? 'id' : 'project_id';
      expect((await tx.query('select 1 from mandu.' + table + ' where ' + key + '=$1', [project.id])).rows).toEqual([]);
    }
  });
  await json(await undo(lead, t.path));
  expect((await projectDetail(lead, project.publicId)).members).toHaveLength(4);
  expect(await json(await member.get(taskPath))).toEqual(before);
  expect(await (await member.get(image)).body()).toEqual(png);
  expect((await json(await member.get('/api/v1/documents/' + doc))).document.body).toBe('이전 내용');
  expect(await json(await withdraw())).toEqual({ requestId: withdrawn });
  expect(await notices({ context: member })).toContainEqual(notice);
  expect(JSON.stringify(await inbox())).toContain(decision);
  expect(JSON.stringify(await waiting())).toContain(requestId);
  expect((await json(await worker.get(workTask))).task.id).toBe(task.id);
  expect((await json(await t.outsider.get('/api/v1/invitations'))).invitations[0].id).toBe(invite);
});

test('삭제와 소유권 이전 수락이 겹치면 한쪽만 성공하고 현재 소유자만 권한을 유지한다', async () => {
  const t = await team();
  const target = (await json(await t.admin.get('/api/v1/me'))).user.id;
  await json(await write(t.lead, t.root + '/members/' + target + '/transfer', {}, { expectedVersion: 1 }));
  const invite = (await json(await t.admin.get('/api/v1/invitations'))).invitations[0].id;
  await confirmDeletion(db, t.owner, t.project);
  const [deletion, accepted] = await Promise.all([
    remove(t.lead, t.path, t.project.name),
    write(t.admin, '/api/v1/invitations/' + invite + '/accept'),
  ]);
  expect([deletion.status(), accepted.status()].sort()).toEqual([200, 403]);
  if (deletion.ok()) {
    await denied(undo(t.admin, t.path));
    await denied(t.admin.get(t.root));
    await json(await undo(t.lead, t.path));
    expect((await projectDetail(t.lead, t.project.publicId)).role).toBe('owner');
  } else {
    expect((await projectDetail(t.admin, t.project.publicId)).role).toBe('owner');
    await denied(t.lead.get(t.path));
    expect(await json(await t.lead.get(pending))).toEqual({ projects: [] });
  }
});

test('구성원이 아닌 책임자가 AI 초대를 수락해도 삭제 요청 후 수락 결과를 다시 받을 수 없다', async () => {
  const t = await team();
  const agent = await addSignedInAgent(db, '새 팀원', secret, t.stranger.id);
  const invite = await json(await write(t.lead, t.root + '/invitations', { accountId: agent.publicId, role: 'member' }), 201);
  const operationId = randomUUID();
  const accept = () => write(t.outsider, '/api/v1/invitations/' + invite.invitation.id + '/accept', {}, { operationId });
  expect(await json(await accept())).toEqual({ project: { id: t.project.publicId } });
  expect(await json(await accept())).toEqual({ project: { id: t.project.publicId } });
  await denied(t.outsider.get(t.root));
  await confirmDeletion(db, t.owner, t.project);
  await json(await remove(t.lead, t.path, t.project.name, 2));
  await denied(accept());
});
