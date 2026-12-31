import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { buildApp, loadConfig } from '@mandu/api';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb } from './env.js';
import { addAgentToken, addProject, addSignedInAgent, addSignedInUser, bearer, confirmDeletion, SESSION_COOKIE, type SeededUser } from './fixtures.js';
import { expectError, write } from './http.js';

let db: Pool;
test.beforeAll(() => {
  db = createPool({ ...migratorDb, max: 3 });
});
const clients: APIRequestContext[] = [];
const children = new Set<ChildProcess>();
const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const changes = '/worker/v1/mock/changes';
const leases = '/worker/v1/mock/leases';
const limits = { enabled: true, parallelism: 1, minutes: 120, daily: 5 };
const off = { action: 'allow', runId: null, state: 'off' };
const bundle = fileURLToPath(new URL('../../apps/worker/dist/mandu.mjs', import.meta.url));

test.afterEach(async () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await expect.poll(() => children.size).toBe(0);
  await Promise.all(clients.splice(0).map((api) => api.dispose()));
});
test.afterAll(() => db.end());

async function client(headers: Record<string, string>) {
  const api = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: headers });
  clients.push(api);
  return api;
}
const web = (user: SeededUser) => client({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` });
async function ok(response: APIResponse, code = 200) {
  expect(response.status(), await response.text()).toBe(code);
  return response.json();
}
type Task = { id: string; version: number };
type Run = { taskId: string; runId: string; generation: number };
function lease(api: APIRequestContext, run: Run, action: string, instance: string, operationId: string = randomUUID()) {
  return write(api, leases, { taskId: run.taskId, runId: run.runId, instance, action }, { expectedVersion: run.generation, operationId });
}
const path = (task: Task) => `/api/v1/tasks/${task.id}/mock`;
const state = async (api: APIRequestContext, task: Task) => (await ok(await api.get(path(task)))).run;
const control = (api: APIRequestContext, task: Task, params = off as Record<string, unknown>) =>
  write(api, path(task), params, { expectedVersion: task.version });
const stop = (api: APIRequestContext, task: Task, run: Run) => control(api, task, { action: 'stop', runId: run.runId, state: 'queued' });
const patch = async (api: APIRequestContext, task: Task, params: object) =>
  (
    await ok(
      await api.patch(`/api/v1/tasks/${task.id}`, {
        headers: { origin: apiUrl },
        data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params },
      }),
    )
  ).task as Task;

async function team(enabled = true) {
  const owner = await addSignedInUser(db, '소유자', secret);
  const manager = await addSignedInUser(db, '책임자', secret);
  const ai = await addSignedInAgent(db, '개발 담당', secret, manager.id);
  const member = await addSignedInUser(db, '다른 팀원', secret);
  const project = await addProject(db, '자동 실행 검증', owner.id, { [ai.id]: 'member', [manager.id]: 'member', [member.id]: 'member' });
  const settings = `/api/v1/projects/${project.publicId}/mock`;
  const admin = await web(owner);
  const human = await web(manager);
  const agent = await client(bearer(ai.agentToken!));
  const other = await client(bearer(await addAgentToken(db, ai.id, '두 번째 서버')));
  if (enabled) await ok(await write(admin, settings, limits, { expectedVersion: 1 }));
  async function create() {
    const task = (
      await ok(
        await write(admin, `/api/v1/projects/${project.publicId}/tasks`, {
          title: '알림 설정 저장 확인',
          goal: '알림 설정을 바꾼 뒤 다시 열어 확인합니다.',
          criteria: '선택한 설정이 그대로 보입니다.',
          ownerId: ai.publicId,
        }),
        201,
      )
    ).task as Task;
    return patch(admin, task, { status: 'active' });
  }
  const task = await create();
  async function allow(item = task) {
    const before = await state(human, item);
    await ok(await control(human, item, { action: 'allow', state: before.state, runId: before.runId }));
    const run = await state(human, item);
    expect(run.state).toBe('queued');
    return { taskId: item.id, runId: run.runId as string, generation: await generation(run.runId) };
  }
  return { admin, human, owner, manager, member, ai, project, settings, agent, other, create, task, allow };
}
async function generation(ref: string): Promise<number> {
  return (await db.query('select generation from mandu.mock_runs where id=$1', [ref])).rows[0].generation;
}
const instance = randomUUID();

test('로그인하지 않은 사람, 외부인, 다른 팀원과 AI는 설정과 허용을 바꾸지 못한다', async () => {
  const t = await team(false);
  expect(await state(t.human, t.task)).toBeNull();
  expect((await t.agent.get(changes)).status()).toBe(204);
  await expectError(await control(t.human, t.task), 403, 'forbidden');
  const anonymous = await client({});
  const outsider = await web(await addSignedInUser(db, '외부인', secret));
  const member = await web(t.member);
  const ai = await web(t.ai);
  const denied = [
    [anonymous, 401, 'unauthenticated'],
    [outsider, 403, 'forbidden'],
    [member, 403, 'forbidden'],
    [ai, 400, 'invalid_request'],
    [t.agent, 401, 'unauthenticated'],
  ] as const;
  for (const [api, code, error] of denied) await expectError(await write(api, t.settings, limits, { expectedVersion: 1 }), code, error);
  await expectError(await write(t.human, t.settings, limits, { expectedVersion: 1 }), 403, 'forbidden');
  expect(await ok(await t.admin.get(t.settings))).toMatchObject({ enabled: false, version: 1, daily: null });
  await ok(await write(t.admin, t.settings, limits, { expectedVersion: 1 }));
  for (const [api, code, error] of denied) await expectError(await control(api, t.task), code, error);
  await expectError(await control(t.admin, t.task), 403, 'forbidden');
  expect(await state(t.human, t.task)).toMatchObject({ state: 'off', history: [] });
  const r = await t.allow();
  for (const [api, code, error] of denied) await expectError(await stop(api, t.task, r), code, error);
  expect((await state(t.human, t.task)).state).toBe('queued');
  await expectError(await lease(t.human, r, 'claim', instance), 401, 'unauthenticated');
  await expectError(await write(t.agent, leases, { ...r, action: 'claim', instance, command: 'invalid' }, { expectedVersion: 1 }), 400, 'invalid_request');
  expect((await state(t.human, t.task)).state).toBe('queued');
});

test('보관하거나 끝난 업무는 허용할 수 없고 이전 허용도 사라진다', async () => {
  const t = await team();
  const r = await t.allow();
  await ok(await write(t.admin, `/api/v1/projects/${t.project.publicId}/archive`, {}, { expectedVersion: 2 }));
  await expectError(await write(t.admin, t.settings, limits, { expectedVersion: 3 }), 403, 'forbidden');
  await expectError(await control(t.human, t.task), 403, 'forbidden');
  await expectError(await lease(t.agent, r, 'claim', instance), 409, 'lease_lost');
  expect(await state(t.admin, t.task)).toBeNull();
  await ok(await write(t.admin, `/api/v1/projects/${t.project.publicId}/restore`, {}, { expectedVersion: 3 }));
  expect(await ok(await t.admin.get(t.settings))).toMatchObject({ enabled: false, version: 4 });
  await ok(await write(t.admin, t.settings, limits, { expectedVersion: 4 }));
  const ended = (await ok(await write(t.admin, `/api/v1/tasks/${t.task.id}/cancel`, { reason: '범위 변경' }, { expectedVersion: t.task.version }))).task;
  await expectError(await control(t.human, ended), 403, 'forbidden');
  await expectError(await control(await web(t.ai), ended), 400, 'invalid_request');
  expect((await state(t.admin, ended)).state).toBe('stopped');
});

test('동시 배정은 하나만 성공하며 중지 뒤 갱신, 결과와 예전 실행을 거절한다', async () => {
  const t = await team();
  const r = await t.allow();
  const issued = await Promise.all([t.agent, t.other].map((api) => lease(api, r, 'claim', instance)));
  expect(issued.map((r) => r.status()).sort()).toEqual([200, 409]);
  const [server, wrong] = issued[0]!.ok() ? [t.agent, t.other] : [t.other, t.agent];
  const op = randomUUID();
  await ok(await lease(server, r, 'start', instance, op));
  await expectError(await lease(server, r, 'start', instance, op), 409, 'lease_lost');
  await expectError(await lease(wrong, r, 'renew', instance), 403, 'forbidden');
  await expectError(await lease(server, r, 'renew', randomUUID()), 403, 'forbidden');
  await expectError(await lease(server, { ...r, generation: 2 }, 'completed', instance), 409, 'lease_lost');
  await ok(await stop(t.human, t.task, r));
  for (const action of ['renew', 'completed', 'failed']) await expectError(await lease(server, r, action, instance), 409, 'stopped');
  expect((await state(t.human, t.task)).state).toBe('stopping');
  await ok(await lease(server, r, 'unknown', instance));
  expect((await state(t.human, t.task)).state).toBe('check');
  await expectError(await control(t.human, t.task), 403, 'forbidden');
  const confirm = { action: 'confirm', state: 'check', runId: r.runId };
  await expectError(await control(await web(t.member), t.task, confirm), 403, 'forbidden');
  await expectError(await control(await web(t.ai), t.task, confirm), 400, 'invalid_request');
  expect((await wrong.get(changes)).status()).toBe(204);
  await ok(await control(t.human, t.task, confirm));
  expect((await server.get(changes)).status()).toBe(204);
  const next = await t.allow();
  expect(next.generation).toBe(2);
  await expectError(await lease(server, r, 'terminated', instance), 409, 'lease_lost');
  await expectError(await lease(server, r, 'renew', instance), 409, 'lease_lost');
  expect((await state(t.human, t.task)).runId).toBe(next.runId);
});

test('중지와 발급이 겹치면 저장된 중지를 뒤집지 못한다', async () => {
  const t = await team();
  const r = await t.allow();
  const [claim, cancel] = await Promise.all([lease(t.agent, r, 'claim', instance), stop(t.human, t.task, r)]);
  await ok(cancel);
  if (claim.ok()) {
    await expectError(await lease(t.agent, r, 'start', instance), 409, 'stopped');
    await ok(await lease(t.agent, r, 'terminated', instance));
  } else await expectError(claim, 409, 'lease_lost');
  expect((await state(t.human, t.task)).state).toBe('stopped');
  expect((await t.other.get(changes)).status()).toBe(204);
});

test('재배정 뒤 새 담당자의 관리자는 이전 서버의 종료를 확인할 수 없다', async () => {
  const t = await team();
  const run = await t.allow();
  await ok(await lease(t.agent, run, 'claim', instance));
  await ok(await lease(t.agent, run, 'start', instance));
  const replacement = await addSignedInAgent(db, '다음 담당', secret, t.member.id);
  await db.query("insert into mandu.memberships(project_id,user_id,role) values($1,$2,'member')", [t.project.id, replacement.id]);
  const changed = await patch(t.admin, t.task, { ownerId: replacement.publicId });
  await ok(await lease(t.agent, run, 'unknown', instance));
  const confirm = { action: 'confirm', state: 'check', runId: run.runId };
  await expectError(await control(await web(t.member), changed, confirm), 403, 'forbidden');
  expect((await state(t.human, changed)).state).toBe('check');
  await ok(await control(t.human, changed, confirm));
  expect((await state(t.human, changed)).state).toBe('stopped');
});

test('목표나 완료 조건이 바뀌면 다시 허용해야 하며 직접 작업하는 동안에는 배정하지 않는다', async () => {
  const t = await team();
  const run = await t.allow();
  const edited = await patch(t.admin, t.task, { goal: '바뀐 목표' });
  await expectError(await lease(t.agent, run, 'claim', instance), 409, 'lease_lost');
  const second = await t.allow(edited);
  const latest = await patch(t.admin, edited, { criteria: '바뀐 조건' });
  await expectError(await lease(t.agent, second, 'claim', instance), 409, 'lease_lost');
  const third = await t.allow(latest);
  const session = randomBytes(32).toString('base64url');
  const send = (signal: string) =>
    t.agent.post('/worker/v1/agent-signals', {
      data: {
        session,
        tool: 'codex',
        signal,
        at: new Date().toISOString(),
        ...(signal === 'link' ? { taskId: latest.id } : {}),
      },
    });
  await ok(await send('link'));
  expect((await t.other.get(changes)).status()).toBe(204);
  await expectError(await lease(t.other, third, 'claim', instance), 409, 'lease_lost');
  expect(await state(t.human, latest)).toMatchObject({ state: 'queued', reason: 'manual' });
  await ok(await send('end'));
  await ok(await lease(t.other, third, 'claim', instance));
  await ok(await send('link'));
  await expectError(await lease(t.other, third, 'start', instance), 409, 'stopped');
});

test('동시 한도와 프로젝트의 자정, 건당 기한을 DB 시각으로 판정한다', async () => {
  const t = await team();
  const second = await t.create();
  const [a, b] = await Promise.all([t.allow(), t.allow(second)]);
  const issued = await Promise.all([lease(t.agent, a, 'claim', instance), lease(t.other, b, 'claim', instance)]);
  expect(issued.map((r) => r.status()).sort()).toEqual([200, 409]);
  const [server, run, queued] = issued[0]!.ok() ? ([t.agent, a, second] as const) : ([t.other, b, t.task] as const);
  expect((await state(t.human, queued)).reason).toBe('parallel');
  const duration = await db.query('select deadline-issued_at as duration,expires_at-issued_at as ttl from mandu.mock_runs where id=$1', [run.runId]);
  expect(duration.rows[0]).toMatchObject({ duration: { hours: 2 }, ttl: { seconds: 30 } });
  await ok(await lease(server, run, 'start', instance));
  await db.query("update mandu.mock_runs set deadline=clock_timestamp()+interval '4 seconds' where id=$1", [run.runId]);
  const renewed = await ok(await lease(server, run, 'renew', instance));
  expect(renewed.ttlMs).toBeLessThanOrEqual(4000);
  await ok(await lease(server, run, 'completed', instance));
  for (let i = 1; i < 5; i++) {
    const item = await ok(await t.agent.get(changes));
    await ok(await lease(t.agent, item, 'claim', instance));
    await ok(await lease(t.agent, item, 'terminated', instance));
    await t.allow(queued);
  }
  expect((await state(t.human, queued)).reason).toBe('daily');
  expect((await t.other.get(changes)).status()).toBe(204);
  await db.query("update mandu.mock_runs set issued_at=date_trunc('day',clock_timestamp(),'Asia/Seoul')-interval '1 second' where id=$1", [run.runId]);
  expect((await ok(await t.other.get(changes))).taskId).toBe(queued.id);
});

test('단절된 실행은 대기 연결로 갱신되지 않고 다른 프로젝트는 계속 실행한다', async () => {
  const t = await team();
  const r = await t.allow();
  await ok(await lease(t.agent, r, 'claim', instance));
  await ok(await lease(t.agent, r, 'start', instance));
  const waiting = t.agent.get(changes, { params: { wait: 1, runId: r.runId } });
  await db.query("update mandu.mock_runs set expires_at=clock_timestamp()-interval '1 second' where id=$1", [r.runId]);
  expect(await ok(await waiting)).toEqual({ kind: 'stop' });
  expect((await state(t.human, t.task)).state).toBe('check');
  await expectError(await lease(t.agent, r, 'renew', instance), 409, 'lease_lost');
  expect((await t.other.get(changes)).status()).toBe(204);
  const other = await team();
  const active = await other.allow();
  await ok(await lease(other.agent, active, 'claim', instance));
  await ok(await lease(other.agent, active, 'start', instance));
  await ok(await lease(other.agent, active, 'completed', instance));
  expect((await state(other.human, other.task)).state).toBe('completed');
});

test('결정에 답하거나 옛 배정을 다시 보내도 중지가 유지된다', async () => {
  const t = await team();
  const run = await t.allow();
  await ok(await stop(t.human, t.task, run));
  const asked = await ok(
    await write(t.agent, `/worker/v1/tasks/${t.task.id}/decision-requests`, {
      question: '어느 화면을 볼까요?',
      background: '확인 범위 선택',
      blocking: true,
      recommended: 1,
      recommendReason: '자주 쓰는 화면',
      options: [
        { name: '업무', impact: '한 화면', reversible: true },
        { name: '대시보드', impact: '전체 업무', reversible: true },
      ],
    }),
    201,
  );
  await ok(await write(t.human, `/api/v1/decision-requests/${asked.decisionId}/answer`, { option: 1 }, { expectedVersion: 1 }));
  await expectError(await lease(t.agent, run, 'claim', instance), 409, 'lease_lost');
  expect((await state(t.human, t.task)).state).toBe('stopped');
  expect((await t.other.get(changes)).status()).toBe(204);
});

function startWorker(user: SeededUser, scenario = 'normal', url = apiUrl, skew = false) {
  const token = join(mkdtempSync(join(tmpdir(), 'mandu-mock-')), 'agent.token');
  writeFileSync(token, user.agentToken!, { mode: 0o600 });
  const clock = skew ? ['--import', 'data:text/javascript,Date.now%3D()%3D%3E0'] : [];
  const child = spawn(process.execPath, [...clock, bundle, 'worker'], {
    stdio: 'ignore',
    env: {
      MANDU_DEV_MOCK_RUNS: '1',
      MANDU_MOCK_SCENARIO: scenario,
      MANDU_URL: url,
      MANDU_TOKEN_FILE: token,
    },
  });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

function descendants(pid: number): number[] {
  try {
    const ids = readFileSync(`/proc/${pid}/task/${pid}/children`, 'ascii').trim().split(/\s+/).map(Number).filter(Boolean);
    return ids.flatMap((id) => [id, ...descendants(id)]);
  } catch {
    return [];
  }
}
async function tree(child: ChildProcess) {
  await expect.poll(() => descendants(child.pid!).length, { timeout: 8000, intervals: [25, 50, 100] }).toBeGreaterThanOrEqual(3);
  return descendants(child.pid!);
}
async function gone(ids: number[]) {
  await expect.poll(() => ids.filter((pid) => existsSync(`/proc/${pid}`)), { timeout: 6000 }).toEqual([]);
}

test('두 프로세스 중 하나만 시작하고 중지하면 하위 작업까지 끝난 뒤 증빙한다', async () => {
  const t = await team();
  const r = await t.allow();
  const workers = [startWorker(t.ai), startWorker(t.ai)];
  await expect.poll(() => workers.flatMap((w) => descendants(w.pid!)).length, { timeout: 8000 }).toBe(3);
  const ids = workers.flatMap((w) => descendants(w.pid!));
  await ok(await stop(t.human, t.task, r));
  await expect.poll(async () => (await state(t.human, t.task)).state).toBe('stopped');
  await gone(ids);
  const events = (await state(t.human, t.task)).history;
  expect(events.map((e: { state: string }) => e.state)).toEqual(['stopped', 'stopping', 'running', 'claimed', 'queued']);
  expect(JSON.stringify(events)).not.toContain(t.ai.agentToken);
  expect((await ok(await t.admin.get(`/api/v1/tasks/${t.task.id}`))).task).toMatchObject({ version: t.task.version, status: 'active', result: '' });
});

test('데몬을 강제 종료하면 감시가 하위 작업을 정리하고 재시작해도 확인 전에는 배정하지 않는다', async () => {
  const t = await team();
  const r = await t.allow();
  const child = startWorker(t.ai);
  const ids = await tree(child);
  child.kill('SIGKILL');
  await gone(ids);
  await db.query("update mandu.mock_runs set expires_at=clock_timestamp()-interval '1 second' where id=$1", [r.runId]);
  const restarted = startWorker(t.ai);
  expect((await state(t.human, t.task)).state).toBe('check');
  expect((await t.other.get(changes)).status()).toBe(204);
  await expectError(await control(t.human, t.task), 403, 'forbidden');
  await ok(await control(t.human, t.task, { action: 'confirm', state: 'check', runId: r.runId }));
  await expect.poll(async () => (await state(t.human, t.task)).state).toBe('stopped');
  expect(descendants(restarted.pid!)).toEqual([]);
});

test('리더가 먼저 끝나도 남은 하위 작업을 거두고 두 번 실패하면 한도 안에서 자동 중지한다', async () => {
  const t = await team();
  await t.allow();
  const child = startWorker(t.ai, 'orphan');
  const ids = await tree(child);
  await expect.poll(async () => (await state(t.human, t.task)).reason, { timeout: 12000 }).toBe('repeated');
  await gone(ids);
  const report = await state(t.human, t.task);
  expect(report.state).toBe('stopped');
  expect(report.history.filter((e: { state: string }) => e.state === 'running')).toHaveLength(2);
  expect(descendants(child.pid!)).toEqual([]);
});

test('갱신 응답을 잃으면 새 기한을 추정하지 않고 프로세스 그룹을 종료한다', async () => {
  const t = await team();
  await t.allow();
  let lost = 0;
  const proxy = createServer(async (req, res) => {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk);
    const body = Buffer.concat(data).toString('utf8');
    const result = await fetch(apiUrl + req.url, {
      method: req.method!,
      headers: { authorization: req.headers.authorization!, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body } : {}),
    });
    const reply = await result.text();
    if (body && JSON.parse(body).params.action === 'renew') {
      lost++;
      res.destroy();
      return;
    }
    res.writeHead(result.status, { 'content-type': 'application/json' }).end(reply);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const addr = proxy.address();
    if (!addr || typeof addr === 'string') throw Error();
    const child = startWorker(t.ai, 'normal', `http://127.0.0.1:${addr.port}`);
    const ids = await tree(child);
    await expect.poll(async () => (await state(t.human, t.task)).state, { timeout: 20000 }).toBe('stopped');
    expect(lost).toBeGreaterThan(0);
    await gone(ids);
    child.kill();
  } finally {
    proxy.close();
    proxy.closeAllConnections();
  }
});

test('허용과 한도를 화면에서 저장하고 휴대전화와 컴퓨터에서 바로 중지한다', async ({ browser }) => {
  const t = await team(false);
  for (const [user, name] of [
    [t.ai, '개발 담당'],
    [t.manager, '김민지'],
    [t.owner, '이서준'],
  ] as const) {
    await db.query('update mandu.users set display_name=$2 where id=$1', [user.id, name]);
  }
  const context = await browser.newContext({ baseURL: apiUrl, locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  const phone = await browser.newContext({ baseURL: apiUrl, locale: 'ko-KR', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const account = (user: SeededUser) => context.addCookies([{ name: SESSION_COOKIE, value: user.sessionToken, url: apiUrl }]);
  try {
    await account(t.owner);
    const page = await context.newPage();
    const root = `/projects/${t.project.publicId}`;
    const url = `${root}/tasks/${t.task.id}`;
    await page.goto(url);
    await expect(page.getByText('알림 설정 저장 확인').first()).toBeVisible();
    await expect(page.getByText('자동 실행(모의)')).toHaveCount(0);
    await page.goto(`${root}/settings`);
    await page.getByLabel('이 프로젝트에서 모의 실행 사용').check();
    await page.getByLabel('동시 실행 건수').fill('1');
    await page.getByLabel('건당 시간(분)').fill('120');
    await page.getByLabel('하루 실행 건수').fill('5');
    if (process.env.MANDU_SHOTS_DIR) await page.screenshot({ path: join(process.env.MANDU_SHOTS_DIR, 'mock-settings.png') });
    await page.getByRole('button', { name: '실행 설정 저장' }).click();
    await expect(page.getByText('실행 설정을 저장했습니다')).toBeVisible();
    await account(t.manager);
    await page.goto(url);
    await page.getByRole('button', { name: '실행 허용' }).click();
    const worker = startWorker(t.ai);
    const ids = await tree(worker);
    await expect(page.getByText('실행 중', { exact: true })).toBeVisible();
    await phone.addCookies(await context.cookies());
    const mobile = await phone.newPage();
    await mobile.goto(url);
    for (const [width, screen] of [
      [1280, page],
      [390, mobile],
    ] as const) {
      const button = screen.getByRole('button', { name: '중지', exact: true });
      await expect(button).toBeInViewport();
      expect(await screen.evaluate('document.documentElement.scrollWidth<=innerWidth')).toBe(true);
      if (process.env.MANDU_SHOTS_DIR) await screen.screenshot({ path: join(process.env.MANDU_SHOTS_DIR, `mock-${width}.png`) });
    }
    await mobile.getByRole('button', { name: '중지', exact: true }).tap();
    await expect(page.getByText('중지됨', { exact: true })).toBeVisible({ timeout: 8000 });
    await gone(ids);
  } finally {
    await Promise.all([context.close(), phone.close()]);
  }
});

test('공백 문자만 있는 목표나 조건으로는 허용을 저장하지 않는다', async () => {
  const t = await team();
  let task = t.task;
  for (const edit of [{ goal: ' \t\n' }, { goal: '확인', criteria: '\n\t ' }]) {
    task = await patch(t.admin, task, edit);
    await expectError(await control(t.human, task), 403, 'forbidden');
    expect(await state(t.human, task)).toMatchObject({ canAllow: false, history: [] });
  }
});

test('서버 기본 설정은 경로가 닫혀 있고 중앙을 다시 시작해도 중지는 유지된다', async () => {
  const t = await team();
  const r = await t.allow();
  const pool = createPool(appDb);
  const unused = async (): Promise<never> => {
    throw new Error('unused');
  };
  const start = (flag: string) =>
    buildApp({
      pool,
      config: loadConfig({ ...apiServerEnv, MANDU_DEV_MOCK_RUNS: flag }),
      oidc: { start: unused, finish: unused, refresh: unused, logoutUrl: () => '/' },
    });
  const headers = bearer(t.ai.agentToken!);
  try {
    const disabled = await start('');
    try {
      const project = await disabled.inject({
        method: 'GET',
        url: `/api/v1/projects/${t.project.publicId}`,
        headers: { cookie: `${SESSION_COOKIE}=${t.owner.sessionToken}` },
      });
      expect(project.statusCode).toBe(200);
      expect(project.json().project).not.toHaveProperty('mockRuns');
      expect((await disabled.inject({ method: 'GET', url: changes, headers })).statusCode).toBe(404);
      expect((await disabled.inject({ method: 'GET', url: t.settings, headers: { cookie: `${SESSION_COOKIE}=${t.owner.sessionToken}` } })).statusCode).toBe(
        404,
      );
    } finally {
      await disabled.close();
    }
    const first = await start('1');
    try {
      expect((await first.inject({ method: 'GET', url: changes, headers })).json()).toMatchObject(r);
    } finally {
      await first.close();
    }
    await ok(await stop(t.human, t.task, r));
    const second = await start('1');
    try {
      expect((await second.inject({ method: 'GET', url: changes, headers })).statusCode).toBe(204);
    } finally {
      await second.close();
    }
  } finally {
    await pool.end();
  }
});

test('로컬 시계가 어긋나도 한 번 갱신하고 모의 실행만 끝낸다', async () => {
  test.setTimeout(45000);
  const t = await team();
  const run = await t.allow();
  const child = startWorker(t.ai, 'normal', apiUrl, true);
  const ids = await tree(child);
  await expect.poll(async () => (await state(t.human, t.task)).state, { timeout: 26000 }).toBe('completed');
  await gone(ids);
  const saved = await db.query('select renewed_at>started_at as renewed, confirmed_at is not null as confirmed from mandu.mock_runs where id=$1', [run.runId]);
  expect(saved.rows[0]).toMatchObject({ renewed: true, confirmed: true });
  expect((await ok(await t.admin.get(`/api/v1/tasks/${t.task.id}`))).task).toMatchObject({ version: t.task.version, status: 'active', result: '' });
});

test('첫 실패와 중지가 겹치면 같은 허용으로 생긴 재시도도 멈춘다', async () => {
  const t = await team();
  const run = await t.allow();
  for (const action of ['claim', 'start', 'failed']) await ok(await lease(t.agent, run, action, instance));
  expect((await state(t.human, t.task)).state).toBe('queued');
  await ok(await stop(t.human, t.task, run));
  expect((await state(t.human, t.task)).state).toBe('stopped');
  expect((await t.agent.get(changes)).status()).toBe(204);
});

test('삭제 요청으로 모의 실행을 중지하면 기존 실행권으로 갱신하거나 결과를 쓸 수 없고 복구해도 재시작하지 않는다', async () => {
  const t = await team();
  const run = await t.allow();
  await ok(await lease(t.agent, run, 'claim', instance));
  await ok(await lease(t.agent, run, 'start', instance));
  const deletion = '/api/v1/projects/' + t.project.publicId + '/deletion';
  expect((await ok(await t.admin.get(deletion))).impact.unconfirmedRuns).toBe(1);
  await confirmDeletion(db, t.owner, t.project);
  await ok(await write(t.admin, deletion, { name: t.project.name }, { expectedVersion: 2 }));
  expect(await ok(await t.agent.get(changes, { params: { runId: run.runId } }))).toEqual({ kind: 'stop' });
  await expectError(await t.admin.get(t.settings), 403, 'forbidden');
  await expectError(await control(t.human, t.task), 403, 'forbidden');
  for (const action of ['start', 'renew', 'completed', 'failed', 'terminated']) await expectError(await lease(t.agent, run, action, instance), 403, 'forbidden');
  await ok(await write(t.admin, deletion + '/undo', {}, { expectedVersion: 3 }));
  expect(await ok(await t.admin.get(t.settings))).toMatchObject({ ...limits, version: 4 });
  expect((await state(t.human, t.task)).state).toBe('stopping');
  await ok(await lease(t.agent, run, 'terminated', instance));
  expect((await state(t.human, t.task)).state).toBe('stopped');
});
