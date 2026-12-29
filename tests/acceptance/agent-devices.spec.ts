import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import {
  agentTokenHash,
  createPool,
  enrollmentCodeHash,
  findAgentToken,
  issueAgentToken,
  listAgentDevices,
  migrate,
  newAgentToken,
  newEnrollmentCode,
  type Pool,
  revokeAgentTokens,
  runDeviceCommand,
  runEnrollCodeCommand,
  runTokenCommand,
  setAccountRights,
  setAgentManager,
  UsageError,
  withScope,
} from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb, superuserDb } from './env.js';
import { addAgentDevice, addProject, addSession, addSignedInAgent, addSignedInUser, bearer, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, write } from './http.js';

/* AI 팀원이 붙은 서버와 원격 등록.
   - 책임지는 사람이 일회용 등록 코드를 만들고, 새 서버가 그 코드와 제 토큰의 지문으로 붙는다. 코드와 토큰의 원문은 DB에 남지 않는다.
   - 코드는 한 번만, 10분 안에, 만든 사람이 그 AI를 책임지는 동안에만 쓸 수 있다. 실패는 구분할 수 없는 같은 401이다.
   - 서버를 끊으면 그 서버의 토큰만 끝나고 다른 서버는 그대로다. 워커 주소로 쓴 이력에는 서버가 남는다.
   - 021을 적용하기 전에 발급한 토큰은 dev-host 서버로 옮겨져 그대로 인증된다.
   다른 시험과 계정을 함께 쓰지 않는다. */

let owner: Pool;
let app: Pool;
let bare: APIRequestContext;
const contexts: APIRequestContext[] = [];
const secret = apiServerEnv.MANDU_SESSION_SECRET!;

test.beforeAll(async () => {
  owner = createPool({ ...migratorDb, max: 2 });
  app = createPool({ ...appDb, max: 2 });
  bare = await contextWith({});
});

test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await owner.end();
  await app.end();
});

async function contextWith(headers: Record<string, string>): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: headers });
  contexts.push(context);
  return context;
}

interface Human {
  user: SeededUser;
  context: APIRequestContext;
}

interface Agent {
  user: SeededUser;
  /** fixtures가 dev-host 서버에 넣어 둔 토큰. */
  token: string;
  worker: APIRequestContext;
  browser: APIRequestContext;
}

const cookieOf = (user: SeededUser) => ({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` });

async function human(label: string): Promise<Human> {
  const user = await addSignedInUser(owner, label, secret);
  return { user, context: await contextWith(cookieOf(user)) };
}

async function agent(label: string, manager: Human | null): Promise<Agent> {
  const user = await addSignedInAgent(owner, label, secret, manager?.user.id ?? null);
  return { user, token: user.agentToken!, worker: await contextWith(bearer(user.agentToken!)), browser: await contextWith(cookieOf(user)) };
}

interface Team {
  project: SeededProject;
  lead: Human;
  ai: Agent;
}

async function team(): Promise<Team> {
  const lead = await human('책임지는 사람');
  const ai = await agent('Claude', lead);
  const project = await addProject(owner, `서버 시험 ${randomUUID().slice(0, 8)}`, lead.user.id, { [ai.user.id]: 'member' });
  return { project, lead, ai };
}

interface Device {
  id: string;
  name: string;
  reportedHost: string;
  clientVersion: string;
  state: 'live' | 'expired' | 'disconnected';
  disconnectedAt: string | null;
  tokenExpiresAt: string | null;
}

interface AgentView {
  id: string;
  displayName: string;
  disabled: boolean;
  devices: Device[];
  enrollments: Array<{ id: string; deviceName: string; deviceId: string | null; expiresAt: string }>;
}

async function agentsOf(who: Human): Promise<AgentView[]> {
  const response = await who.context.get('/api/v1/agents');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).agents as AgentView[];
}

const agentOf = async (who: Human, ai: Agent): Promise<AgentView> => (await agentsOf(who)).find((item) => item.id === ai.user.publicId)!;

interface Created {
  id: string;
  deviceName: string;
  expiresAt: string;
  code: string;
}

const createCode = (who: { context: APIRequestContext }, agentId: string, params: Record<string, unknown>, operationId: string = randomUUID()) =>
  write(who.context, `/api/v1/agents/${agentId}/enrollments`, params, { operationId });

async function codeFor(who: Human, ai: Agent, params: Record<string, unknown>): Promise<Created> {
  const response = await createCode(who, ai.user.publicId, params);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).enrollment as Created;
}

const hashText = (token: string) => createHash('sha256').update(token).digest('base64url');

/** 새 서버가 하는 일: 토큰을 제 쪽에서 만들고 코드와 토큰의 지문만 보낸다. 쿠키도 Origin도 싣지 않는다. */
const redeem = (code: string, token: string, extra: Record<string, unknown> = {}) =>
  bare.post('/worker/v1/enrollments', { data: { code, tokenHash: hashText(token), host: 'dev3.internal', clientVersion: '0.0.0+test', ...extra } });

interface Enrolled {
  token: string;
  worker: APIRequestContext;
  device: { id: string; name: string };
}

/** 코드를 만들어 새 서버를 붙이고, 그 서버의 토큰으로 부르는 연결을 돌려준다. */
async function enroll(who: Human, ai: Agent, params: Record<string, unknown>): Promise<Enrolled> {
  const created = await codeFor(who, ai, params);
  const token = newAgentToken();
  const response = await redeem(created.code, token);
  expect(response.status(), await response.text()).toBe(201);
  return { token, worker: await contextWith(bearer(token)), device: (await response.json()).device as { id: string; name: string } };
}

const disconnect = (who: { context: APIRequestContext }, deviceId: string) => write(who.context, `/api/v1/devices/${deviceId}/disconnect`);
const statusOf = async (token: string) => (await (await contextWith(bearer(token))).get('/worker/v1/me')).status();
const count = async (sql: string, params: unknown[]) => Number((await owner.query<{ n: string }>(`select count(*) as n from ${sql}`, params)).rows[0]!.n);

test('책임지는 사람이 만든 코드로 새 서버가 붙고, 그 서버의 토큰으로 워커 주소를 쓴다. 코드와 토큰의 원문은 DB와 요청 번호 기록에 남지 않는다', async () => {
  const t = await team();
  // 처음에는 fixtures가 넣은 dev-host 서버 하나가 보인다.
  expect((await agentOf(t.lead, t.ai)).devices.map((device) => [device.name, device.state])).toEqual([['dev-host', 'live']]);

  const operationId = randomUUID();
  const first = await createCode(t.lead, t.ai.user.publicId, { name: '  dev3 ' }, operationId);
  expect(first.status(), await first.text()).toBe(201);
  const created = (await first.json()).enrollment as Created;
  expect(created.code).toMatch(/^mandu_enr_[A-Za-z0-9_-]{43}$/);
  // 이름은 앞뒤 공백을 떼어 둔다. 10분 뒤 끝난다.
  expect(created.deviceName).toBe('dev3');
  const minutes = (new Date(created.expiresAt).getTime() - Date.now()) / 60_000;
  expect(minutes).toBeGreaterThan(9.5);
  expect(minutes).toBeLessThan(10.1);

  // 같은 요청 번호를 다시 보내면 코드는 하나만 생기고, 다시 온 응답에는 원문이 없다.
  const again = await createCode(t.lead, t.ai.user.publicId, { name: '  dev3 ' }, operationId);
  expect(again.status()).toBe(201);
  expect((await again.json()).enrollment).toEqual({ id: created.id, deviceName: 'dev3', expiresAt: created.expiresAt });
  expect(await count('mandu.agent_enrollments where user_id = $1', [t.ai.user.id])).toBe(1);

  // DB에는 지문만 있다. 코드를 만든 요청의 기록에도 원문이 없다.
  const stored = await owner.query<{ row: string; code_hash: Buffer }>('select e::text as row, code_hash from mandu.agent_enrollments e where e.public_id = $1', [created.id]);
  expect(stored.rows[0]!.code_hash.equals(createHash('sha256').update(created.code).digest())).toBe(true);
  const operations = await owner.query<{ dump: string }>("select coalesce(string_agg(o::text, ' '), '') as dump from mandu.operations o where o.user_id = $1", [t.lead.user.id]);
  expect(operations.rows[0]!.dump).toContain('create_agent_enrollment');
  for (const text of [stored.rows[0]!.row, operations.rows[0]!.dump]) {
    expect(text).not.toContain('mandu_enr_');
    expect(text).not.toContain(created.code.slice('mandu_enr_'.length));
  }
  // 목록에는 열린 코드의 번호와 이름만 보인다.
  const listed = await agentOf(t.lead, t.ai);
  expect(listed.enrollments).toEqual([{ id: created.id, deviceName: 'dev3', deviceId: null, createdAt: expect.any(String), expiresAt: created.expiresAt }]);
  expect(JSON.stringify(listed)).not.toMatch(/mandu_enr_|mandu_agt_|code_hash|codeHash/);

  // 새 서버: 토큰을 제 쪽에서 만들어 지문만 보낸다.
  const token = newAgentToken();
  const response = await redeem(created.code, token);
  expect(response.status(), await response.text()).toBe(201);
  const body = await response.json();
  expect(body).toEqual({
    device: { id: expect.any(String), name: 'dev3' },
    account: { id: t.ai.user.publicId, displayName: t.ai.user.displayName, managedBy: { displayName: t.lead.user.displayName } },
    expiresAt: expect.any(String),
  });
  expect(await response.text()).not.toMatch(/mandu_enr_|mandu_agt_/);
  const days = (new Date(body.expiresAt).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);

  // 토큰의 원문은 어디에도 저장되지 않았다. 아직 쓰지 않은 토큰이다.
  const tokenRow = await owner.query<{ row: string; first_used_at: Date | null }>('select t::text as row, first_used_at from mandu.agent_tokens t where t.token_hash = $1', [agentTokenHash(token)]);
  expect(tokenRow.rows[0]!.first_used_at).toBeNull();
  expect(tokenRow.rows[0]!.row).not.toContain(token.slice('mandu_agt_'.length));

  // 그 토큰으로 워커 주소가 인증되고, 어느 서버인지 함께 알려 준다.
  const worker = await contextWith(bearer(token));
  const me = await worker.get('/worker/v1/me');
  expect(me.status()).toBe(200);
  expect(await me.json()).toEqual({
    progressHandoff: true,
    account: { id: t.ai.user.publicId, displayName: t.ai.user.displayName, kind: 'agent', managedBy: { displayName: t.lead.user.displayName } },
    device: { id: body.device.id, name: 'dev3' },
  });
  expect((await (await worker.get('/worker/v1/device')).json()).device).toEqual({ id: body.device.id, name: 'dev3', tokenExpiresAt: body.expiresAt });
  expect((await owner.query<{ first_used_at: Date | null }>('select first_used_at from mandu.agent_tokens where token_hash = $1', [agentTokenHash(token)])).rows[0]!.first_used_at).not.toBeNull();
  // 원래 서버의 토큰은 그대로다. 두 서버가 한 계정으로 나란히 쓴다.
  expect((await (await t.ai.worker.get('/worker/v1/me')).json()).device.name).toBe('dev-host');

  // 목록에 새 서버가 이름, 알려 준 호스트와 함께 보이고 열린 코드는 없다.
  const after = await agentOf(t.lead, t.ai);
  expect(after.enrollments).toEqual([]);
  expect(after.devices.map((device) => [device.name, device.state, device.reportedHost, device.clientVersion])).toEqual([
    ['dev-host', 'live', '', ''],
    ['dev3', 'live', 'dev3.internal', '0.0.0+test'],
  ]);
  expect(new Date(after.devices[1]!.tokenExpiresAt!).getTime()).toBe(new Date(body.expiresAt).getTime());
  expect((await owner.query<{ enrolled_by: string }>('select enrolled_by from mandu.agent_devices where public_id = $1', [body.device.id])).rows[0]!.enrolled_by).toBe(t.lead.user.id);
});

test('쓴 코드는 다른 토큰으로 다시 쓸 수 없고, 같은 요청의 재전송은 서버와 토큰을 늘리지 않으며, 동시에 온 두 건은 하나만 붙는다', async () => {
  const t = await team();
  const created = await codeFor(t.lead, t.ai, { name: 'dev3' });
  const token = newAgentToken();
  const first = await redeem(created.code, token);
  expect(first.status()).toBe(201);
  const devices = () => count('mandu.agent_devices where user_id = $1', [t.ai.user.id]);
  const tokens = () => count('mandu.agent_tokens where user_id = $1', [t.ai.user.id]);
  expect([await devices(), await tokens()]).toEqual([2, 2]);

  // 응답을 잃고 같은 본문을 다시 보낸 경우: 같은 서버가 돌아오고 아무것도 늘지 않는다.
  const resent = await redeem(created.code, token);
  expect(resent.status()).toBe(201);
  expect(await resent.json()).toEqual(await first.json());
  expect([await devices(), await tokens()]).toEqual([2, 2]);

  // 코드를 가로챈 쪽이 제 토큰의 지문으로 다시 쓰면 거절된다. 서버도 토큰도 늘지 않고, 그 토큰은 인증되지 않는다.
  const stolen = newAgentToken();
  const reused = await redeem(created.code, stolen);
  await expectError(reused, 401, 'unauthenticated');
  expect([await devices(), await tokens()]).toEqual([2, 2]);
  expect(await statusOf(stolen)).toBe(401);
  expect(await statusOf(token)).toBe(200);

  // 같은 코드로 동시에 온 두 건(토큰이 다름)은 하나만 성공한다.
  const racing = await codeFor(t.lead, t.ai, { name: 'dev4' });
  const [a, b] = [newAgentToken(), newAgentToken()];
  const results = await Promise.all([redeem(racing.code, a), redeem(racing.code, b)]);
  expect(results.map((response) => response.status()).sort()).toEqual([201, 401]);
  expect([await devices(), await tokens()]).toEqual([3, 3]);
  expect([await statusOf(a), await statusOf(b)].sort()).toEqual([200, 401]);

  // 이미 있는 토큰의 지문으로는 붙지 못한다(남의 토큰을 제 서버에 묶을 수 없다).
  const third = await codeFor(t.lead, t.ai, { name: 'dev5' });
  await expectError(await redeem(third.code, t.ai.token), 401, 'unauthenticated');
  expect(await statusOf(t.ai.token)).toBe(200);

  // 10분이 지난 코드, 취소한 코드, 없는 코드는 모두 쓴 코드와 글자 하나까지 같은 401이다.
  await owner.query("update mandu.agent_enrollments set expires_at = now() - interval '1 second' where public_id = $1", [third.id]);
  const expired = await redeem(third.code, newAgentToken());
  const fourth = await codeFor(t.lead, t.ai, { name: 'dev6' });
  expect((await write(t.lead.context, `/api/v1/enrollments/${fourth.id}/cancel`)).status()).toBe(200);
  const canceled = await redeem(fourth.code, newAgentToken());
  const unknown = await redeem(newEnrollmentCode(), newAgentToken());
  const bodies = new Set<string>([await reused.text()]);
  for (const response of [expired, canceled, unknown]) {
    await expectError(response, 401, 'unauthenticated');
    bodies.add(await response.text());
  }
  expect(bodies.size).toBe(1);
  expect([await devices(), await tokens()]).toEqual([3, 3]);
  // 9분 지난 코드는 아직 된다(경계가 반대로 걸리지 않았는지).
  const late = await codeFor(t.lead, t.ai, { name: 'dev7' });
  await owner.query("update mandu.agent_enrollments set created_at = now() - interval '9 minutes', expires_at = now() + interval '1 minute' where public_id = $1", [late.id]);
  expect((await redeem(late.code, newAgentToken())).status()).toBe(201);

  // 주소의 질의 값으로 코드를 보내거나, 계정이나 서버 이름을 본문에 실으면 형식 오류다. Origin이 실리면 거절한다.
  const fresh = await codeFor(t.lead, t.ai, { name: 'dev8' });
  const fine = { code: fresh.code, tokenHash: hashText(newAgentToken()) };
  expect((await bare.post(`/worker/v1/enrollments?code=${fresh.code}`, { data: fine })).status()).toBe(400);
  expect((await bare.post('/worker/v1/enrollments', { data: { ...fine, accountId: t.ai.user.publicId } })).status()).toBe(400);
  expect((await bare.post('/worker/v1/enrollments', { data: { ...fine, name: 'other' } })).status()).toBe(400);
  await expectError(await bare.post('/worker/v1/enrollments', { data: fine, headers: { origin: apiUrl } }), 403, 'forbidden');
  // 세션 쿠키만으로는 붙지 않는다. 책임지는 사람의 브라우저가 이 경로를 불러도 코드가 맞아야 한다.
  await expectError(await t.lead.context.post('/worker/v1/enrollments', { data: { code: newEnrollmentCode(), tokenHash: fine.tokenHash } }), 401, 'unauthenticated');
  expect(await count('mandu.agent_devices where user_id = $1 and name = $2', [t.ai.user.id, 'dev8'])).toBe(0);
});

test('남이 책임지는 AI에는 코드를 만들 수 없고 없는 AI와 같은 답을 받는다. AI의 세션과 토큰으로는 서버를 늘리거나 끊을 수 없다', async () => {
  const t = await team();
  const mallory = await human('다른 사람');
  const hers = await agent('맬러리의 AI', mallory);
  const sameAnswer = async (seenResponse: APIResponse, missingResponse: APIResponse) => {
    await expectError(seenResponse, 403, 'forbidden');
    await expectError(missingResponse, 403, 'forbidden');
    expect(await seenResponse.text()).toBe(await missingResponse.text());
  };

  // 코드 만들기: 남의 AI, 사람 계정, 없는 계정이 모두 같은 거절이다.
  await sameAnswer(await createCode(mallory, t.ai.user.publicId, { name: 'evil' }), await createCode(mallory, randomUUID(), { name: 'evil' }));
  await expectError(await createCode(mallory, t.lead.user.publicId, { name: 'evil' }), 403, 'forbidden');
  // 남의 AI의 서버를 다시 붙이는 코드도, 내 AI에 남의 서버를 붙이는 코드도 만들 수 없다.
  const leadDevice = (await agentOf(t.lead, t.ai)).devices[0]!;
  await expectError(await createCode(mallory, t.ai.user.publicId, { deviceId: leadDevice.id }), 403, 'forbidden');
  await expectError(await createCode(mallory, hers.user.publicId, { deviceId: leadDevice.id }), 403, 'forbidden');
  expect(await count('mandu.agent_enrollments where user_id = $1', [t.ai.user.id])).toBe(0);

  // 취소와 끊기도 책임지는 사람만 한다. 남의 것과 없는 것이 같은 답이다.
  const open = await codeFor(t.lead, t.ai, { name: 'dev3' });
  await sameAnswer(await write(mallory.context, `/api/v1/enrollments/${open.id}/cancel`), await write(mallory.context, `/api/v1/enrollments/${randomUUID()}/cancel`));
  await sameAnswer(await disconnect(mallory, leadDevice.id), await disconnect(mallory, randomUUID()));
  expect(await statusOf(t.ai.token)).toBe(200);
  expect((await redeem(open.code, newAgentToken())).status()).toBe(201);
  // 남의 목록에는 내 AI와 서버가 없다.
  expect((await agentsOf(mallory)).map((item) => item.id)).toEqual([hers.user.publicId]);
  expect(JSON.stringify(await agentsOf(mallory))).not.toContain(leadDevice.id);

  // AI 팀원의 브라우저 세션은 읽기만 된다. 자기 계정에 서버를 붙이는 코드를 만들 수 없고 끊지도 못한다.
  for (const response of [
    await createCode({ context: t.ai.browser }, t.ai.user.publicId, { name: 'self' }),
    await disconnect({ context: t.ai.browser }, leadDevice.id),
    await write(t.ai.browser, `/api/v1/enrollments/${open.id}/cancel`),
  ]) {
    await expectError(response, 400, 'invalid_request');
    expect((await response.json()).message).toBe('session.read_only');
  }
  // AI의 세션으로 읽는 목록은 비어 있다(AI는 누구도 책임지지 않는다).
  expect(await (await t.ai.browser.get('/api/v1/agents')).json()).toEqual({ agents: [] });
  // 토큰으로는 /api/v1의 경로가 인증되지 않고, 워커 주소에는 코드를 만드는 경로가 없다.
  await expectError(await t.ai.worker.post(`/api/v1/agents/${t.ai.user.publicId}/enrollments`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { name: 'self' } } }), 401, 'unauthenticated');
  expect((await write(t.ai.worker, `/worker/v1/agents/${t.ai.user.publicId}/enrollments`, { name: 'self' })).status()).toBe(404);
  // API를 지나지 않고 DB 함수를 직접 불러도 같다: 워커 주소의 길로 온 AI 계정과 읽기 전용이 아닌 AI의 세션은 거절된다.
  const hash = enrollmentCodeHash(newEnrollmentCode());
  const direct = (scope: { channel?: 'worker' }) =>
    withScope(app, { userId: t.ai.user.id, access: 'write', ...scope }, (tx) => tx.query('select mandu.create_agent_enrollment($1, null, $2, $3)', [t.ai.user.publicId, 'self', hash]));
  await expect(direct({ channel: 'worker' })).rejects.toMatchObject({ code: 'MD403' });
  await expect(direct({})).rejects.toMatchObject({ code: 'MD400', message: 'session.read_only' });
  await expect(withScope(app, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, (tx) => tx.query('select mandu.disconnect_agent_device($1)', [leadDevice.id]))).rejects.toMatchObject({ code: 'MD403' });
  expect(await count('mandu.agent_enrollments where user_id = $1 and device_name = $2', [t.ai.user.id, 'self'])).toBe(0);

  // 본문에 붙일 계정을 적어 보내면 형식 오류다. 주소의 AI와 로그인한 사람으로만 정해진다.
  expect((await createCode(mallory, hers.user.publicId, { name: 'dev3', accountId: t.ai.user.publicId })).status()).toBe(400);

  // 앱 계정은 두 표를 직접 읽거나 쓸 수 없고, 운영자용 함수를 부를 수 없다.
  for (const sql of [
    'select * from mandu.agent_devices',
    'select * from mandu.agent_enrollments',
    'update mandu.agent_devices set disconnected_at = null',
    "select mandu_private.disconnect_agent_device('x', 'y')",
    'select mandu_private.disconnect_agent_devices(1)',
    "select * from mandu_private.create_agent_enrollment('x', null, 'y', '\\x00')",
  ]) {
    await expect(app.query(sql), sql).rejects.toThrow(/permission denied/);
    await expect(withScope(app, { userId: t.lead.user.id, access: 'write' }, (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
  }
});

test('코드를 만든 뒤 책임지는 사람이 바뀌거나 정지되면 그 코드는 쓸 수 없고, 정지를 풀면 다시 된다', async () => {
  const t = await team();
  const carol = await human('새 책임자');
  const enrolled = await enroll(t.lead, t.ai, { name: 'dev3' });
  const open = await codeFor(t.lead, t.ai, { name: 'dev4' });

  // 책임지는 사람이 정지되면 서버의 토큰도, 열린 코드도 거절된다. 계정의 상태는 요청마다 다시 읽는다.
  await setAccountRights(migratorDb, t.lead.user.publicId, { disabled: true });
  expect([await statusOf(t.ai.token), await statusOf(enrolled.token)]).toEqual([401, 401]);
  const whileDisabled = newAgentToken();
  await expectError(await redeem(open.code, whileDisabled), 401, 'unauthenticated');
  expect(await count('mandu.agent_devices where user_id = $1', [t.ai.user.id])).toBe(2);
  // 다시 켜면 토큰이 돌아오고, 아직 10분 안인 코드도 쓸 수 있다.
  await setAccountRights(migratorDb, t.lead.user.publicId, { disabled: false });
  // 정지하면서 지워진 세션 대신 다시 로그인한 세션을 쓴다.
  t.lead.context = await contextWith({ cookie: `${SESSION_COOKIE}=${await addSession(owner, t.lead.user.id, secret)}` });
  expect([await statusOf(t.ai.token), await statusOf(enrolled.token)]).toEqual([200, 200]);
  expect((await redeem(open.code, newAgentToken())).status()).toBe(201);
  // AI 계정이 정지돼도 같다.
  const whileAgentDisabled = await codeFor(t.lead, t.ai, { name: 'dev5' });
  await setAccountRights(migratorDb, t.ai.user.publicId, { disabled: true });
  await expectError(await redeem(whileAgentDisabled.code, newAgentToken()), 401, 'unauthenticated');
  const refused = await createCode(t.lead, t.ai.user.publicId, { name: 'dev6' });
  await expectError(refused, 400, 'invalid_request');
  expect((await refused.json()).message).toBe('agent.disabled');
  await setAccountRights(migratorDb, t.ai.user.publicId, { disabled: false });

  // 책임지는 사람을 다른 사람으로 바꾸면 모든 서버가 끊기고 열린 코드가 취소된다. 전 책임자가 만든 코드로는 붙지 못한다.
  const before = await codeFor(t.lead, t.ai, { name: 'dev7' });
  await setAgentManager(migratorDb, t.ai.user.publicId, carol.user.publicId);
  expect([await statusOf(t.ai.token), await statusOf(enrolled.token)]).toEqual([401, 401]);
  await expectError(await redeem(before.code, newAgentToken()), 401, 'unauthenticated');
  await expectError(await t.ai.browser.get('/api/v1/me'), 401, 'unauthenticated');
  // 취소 표시를 지워 "책임지는 사람이 그대로인지"의 확인만 남겨도 거절된다(코드는 만든 사람에게 묶여 있다).
  await owner.query('update mandu.agent_enrollments set canceled_at = null where public_id = $1', [before.id]);
  await expectError(await redeem(before.code, newAgentToken()), 401, 'unauthenticated');

  // 새 책임자의 목록에는 그 AI가 보이지만 살아 있는 서버와 열린 코드가 없다. 전 책임자의 목록에서는 사라진다.
  const mine = await agentOf(carol, t.ai);
  expect(mine.devices.length).toBeGreaterThan(0);
  expect(mine.devices.every((device) => device.state === 'disconnected' && device.tokenExpiresAt === null)).toBe(true);
  expect(mine.enrollments).toEqual([]);
  expect(await agentsOf(t.lead)).toEqual([]);
  // 전 책임자는 더 붙이지도 끊지도 못한다. 새 책임자가 다시 붙이면 된다.
  await expectError(await createCode(t.lead, t.ai.user.publicId, { name: 'dev8' }), 403, 'forbidden');
  const again = await enroll(carol, t.ai, { name: 'dev3' });
  expect((await (await again.worker.get('/worker/v1/me')).json()).account.managedBy).toEqual({ displayName: carol.user.displayName });
});

test('서버 하나를 끊으면 그 서버의 토큰과 쓰지 않은 다음 토큰만 끝나고 다른 서버는 그대로다. 끊은 뒤에 남는 자격이 없다', async () => {
  const t = await team();
  const dev3 = await enroll(t.lead, t.ai, { name: 'dev3' });
  const dev4 = await enroll(t.lead, t.ai, { name: 'dev4' });
  const dev3Id = (await owner.query<{ id: string }>('select id from mandu.agent_devices where public_id = $1', [dev3.device.id])).rows[0]!.id;
  expect((await dev3.worker.get('/worker/v1/me')).status()).toBe(200);
  // dev3에 아직 쓰지 않은 다음 토큰이 하나 더 있고, 다시 붙이는 코드도 열려 있다.
  const next = newAgentToken();
  await owner.query("insert into mandu.agent_tokens (token_hash, user_id, device_id, expires_at) values ($1, $2, $3, now() + interval '30 days')", [agentTokenHash(next), t.ai.user.id, dev3Id]);
  const reattach = await codeFor(t.lead, t.ai, { deviceId: dev3.device.id });

  const done = await disconnect(t.lead, dev3.device.id);
  expect(done.status(), await done.text()).toBe(200);
  expect(await done.json()).toEqual({});
  // 다음 요청부터 거절된다. 다른 서버와 원래 서버는 그대로다.
  expect([await statusOf(dev3.token), await statusOf(next)]).toEqual([401, 401]);
  expect([await statusOf(dev4.token), await statusOf(t.ai.token)]).toEqual([200, 200]);
  await expectError(await redeem(reattach.code, newAgentToken()), 401, 'unauthenticated');
  // 끊은 서버의 응답은 틀린 토큰의 응답과 글자 하나까지 같다.
  const refused = await (await contextWith(bearer(dev3.token))).get('/worker/v1/me');
  expect(await refused.text()).toBe(await (await (await contextWith(bearer(newAgentToken()))).get('/worker/v1/me')).text());
  // 회수 표시만 지워도 되살아나지 않는다(끊은 서버인지를 따로 본다).
  await owner.query('update mandu.agent_tokens set revoked_at = null where device_id = $1', [dev3Id]);
  expect([await statusOf(dev3.token), await statusOf(next)]).toEqual([401, 401]);
  await owner.query('update mandu.agent_tokens set revoked_at = now() where device_id = $1', [dev3Id]);

  // 두 번 끊어도 같은 결과이고 끊은 때와 끊은 사람이 바뀌지 않는다.
  const row = () => owner.query<{ disconnected_at: Date; disconnected_by: string }>('select disconnected_at, disconnected_by from mandu.agent_devices where id = $1', [dev3Id]);
  const first = (await row()).rows[0]!;
  expect(first.disconnected_by).toBe(t.lead.user.id);
  expect((await disconnect(t.lead, dev3.device.id)).status()).toBe(200);
  expect((await row()).rows[0]).toEqual(first);

  // 목록에는 끊은 서버로 남는다. 끊은 서버는 다시 붙이는 코드를 만들 수 없고, 같은 이름으로 새로 붙인다.
  const listed = await agentOf(t.lead, t.ai);
  expect(listed.devices.map((device) => [device.name, device.state])).toEqual([['dev-host', 'live'], ['dev4', 'live'], ['dev3', 'disconnected']]);
  await expectError(await createCode(t.lead, t.ai.user.publicId, { deviceId: dev3.device.id }), 403, 'forbidden');
  const renewed = await enroll(t.lead, t.ai, { name: 'dev3' });
  expect(renewed.device.id).not.toBe(dev3.device.id);
  expect(await statusOf(dev3.token)).toBe(401);
});

test('쓰지 않은 다음 토큰을 처음 쓰면 그 서버의 옛 토큰이 끝나고, 다시 붙이면 그 서버에 남은 토큰이 모두 끝난다. 다른 서버는 그대로다', async () => {
  const t = await team();
  const dev3 = await enroll(t.lead, t.ai, { name: 'dev3' });
  expect(await statusOf(dev3.token)).toBe(200);
  const dev3Id = (await owner.query<{ id: string }>('select id from mandu.agent_devices where public_id = $1', [dev3.device.id])).rows[0]!.id;

  // 다음 토큰이 있어도 쓰기 전에는 옛 토큰이 살아 있다(응답을 잃은 교체를 옛 토큰으로 다시 시도할 수 있다).
  const next = newAgentToken();
  await owner.query("insert into mandu.agent_tokens (token_hash, user_id, device_id, expires_at) values ($1, $2, $3, now() + interval '30 days')", [agentTokenHash(next), t.ai.user.id, dev3Id]);
  expect(await statusOf(dev3.token)).toBe(200);
  // 다음 토큰을 처음 쓰는 순간 옛 토큰이 끝난다. 훔친 쪽이 먼저 넘어가면 진짜 서버가 401을 받아 드러난다.
  expect(await statusOf(next)).toBe(200);
  expect(await statusOf(dev3.token)).toBe(401);
  expect(await statusOf(next)).toBe(200);
  expect(await statusOf(t.ai.token)).toBe(200);

  // 다시 붙이기: 같은 서버에 새 토큰 하나만 남는다.
  const created = await codeFor(t.lead, t.ai, { deviceId: dev3.device.id });
  expect(created.deviceName).toBe('dev3');
  expect((await agentOf(t.lead, t.ai)).enrollments).toEqual([expect.objectContaining({ id: created.id, deviceId: dev3.device.id })]);
  const fresh = newAgentToken();
  const response = await redeem(created.code, fresh, { host: 'dev3-new.internal' });
  expect(response.status(), await response.text()).toBe(201);
  expect((await response.json()).device).toEqual(dev3.device);
  expect([await statusOf(next), await statusOf(fresh), await statusOf(t.ai.token)]).toEqual([401, 200, 200]);
  const listed = await agentOf(t.lead, t.ai);
  expect(listed.devices.map((device) => [device.name, device.state, device.reportedHost])).toEqual([['dev-host', 'live', ''], ['dev3', 'live', 'dev3-new.internal']]);

  // 토큰이 모두 끝난 서버는 끊지 않았어도 "토큰이 끝남"으로 보인다. 다시 붙이면 된다.
  await owner.query("update mandu.agent_tokens set last_used_at = now() - interval '15 days' where device_id = $1", [dev3Id]);
  expect(await statusOf(fresh)).toBe(401);
  expect((await agentOf(t.lead, t.ai)).devices.find((device) => device.name === 'dev3')).toMatchObject({ state: 'expired', tokenExpiresAt: null });
});

/** 그 서버가 하는 교체: 다음 토큰을 제 쪽에서 만들고 지문만 보낸다. 지금 토큰으로 인증한다. */
const rotate = async (current: string, next: string, operationId: string = randomUUID()) =>
  (await contextWith(bearer(current))).post('/worker/v1/device/token', { data: { update: { operationId, expectedVersion: 0 }, params: { tokenHash: hashText(next) } } });

test('만료가 가까운 토큰은 그 서버가 다음 토큰으로 바꾼다. 응답을 잃어도 옛 토큰으로 다시 할 수 있고, 다음 토큰을 처음 쓰면 옛 토큰이 끝나며, 원문은 DB에 남지 않는다', async () => {
  const t = await team();
  const dev3 = await enroll(t.lead, t.ai, { name: 'dev3' });
  expect(await statusOf(dev3.token)).toBe(200);
  const dev3Id = (await owner.query<{ id: string }>('select id from mandu.agent_devices where public_id = $1', [dev3.device.id])).rows[0]!.id;
  const live = () => count('mandu.agent_tokens where device_id = $1 and revoked_at is null', [dev3Id]);
  const rows = () => count('mandu.agent_tokens where device_id = $1', [dev3Id]);

  // 교체: 응답에는 새 토큰의 만료만 있다. 서버에는 지금 토큰과 쓰지 않은 다음 토큰, 둘이 있다.
  const first = newAgentToken();
  const operationId = randomUUID();
  const rotated = await rotate(dev3.token, first, operationId);
  expect(rotated.status(), await rotated.text()).toBe(201);
  const body = (await rotated.json()) as { token: { expiresAt: string } };
  expect(Object.keys(body)).toEqual(['token']);
  expect(Object.keys(body.token)).toEqual(['expiresAt']);
  const days = (Date.parse(body.token.expiresAt) - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);
  expect([await live(), await rows()]).toEqual([2, 2]);
  const stored = await owner.query<{ first_used_at: Date | null; note: string }>('select first_used_at, note from mandu.agent_tokens where token_hash = $1', [agentTokenHash(first)]);
  expect(stored.rows).toEqual([{ first_used_at: null, note: 'rotate' }]);

  // 응답을 잃은 교체: 같은 요청 번호와 같은 본문을 옛 토큰으로 다시 보내면 같은 답이고 토큰이 늘지 않는다.
  const again = await rotate(dev3.token, first, operationId);
  expect(again.status()).toBe(201);
  expect(await again.json()).toEqual(body);
  // 요청 번호가 달라도 같은 지문이면 같은 결과다.
  const sameHash = await rotate(dev3.token, first);
  expect(sameHash.status(), await sameHash.text()).toBe(201);
  expect(await sameHash.json()).toEqual(body);
  expect([await live(), await rows()]).toEqual([2, 2]);
  // 같은 요청 번호에 다른 지문은 다른 요청이다.
  await expectError(await rotate(dev3.token, newAgentToken(), operationId), 409, 'operation_conflict');

  // 파일을 바꾸기 전에 멈춘 교체: 옛 토큰은 그대로 살아 있고, 다시 교체하면 앞의 쓰지 않은 다음 토큰이 끝난다.
  expect(await statusOf(dev3.token)).toBe(200);
  const second = newAgentToken();
  expect((await rotate(dev3.token, second)).status()).toBe(201);
  expect([await live(), await rows()]).toEqual([2, 3]);
  expect(await statusOf(first)).toBe(401);
  expect(await statusOf(dev3.token)).toBe(200);

  // 다음 토큰을 처음 쓴 순간 옛 토큰이 끝난다. 끝난 토큰으로는 교체도 못 한다.
  expect(await statusOf(second)).toBe(200);
  expect(await statusOf(dev3.token)).toBe(401);
  await expectError(await rotate(dev3.token, newAgentToken()), 401, 'unauthenticated');
  expect([await live(), await rows()]).toEqual([1, 3]);
  // 다른 서버는 그대로다.
  expect(await statusOf(t.ai.token)).toBe(200);

  // 이미 있는 토큰의 지문(쓰는 토큰, 끝난 토큰, 다른 서버의 토큰)으로는 교체하지 못한다.
  for (const taken of [second, dev3.token, first, t.ai.token]) await expectError(await rotate(second, taken), 403, 'forbidden');
  expect([await live(), await rows()]).toEqual([1, 3]);

  // 원문은 DB의 어느 칸에도 없다. 요청 번호 기록에는 지문도 없다.
  const dump = await owner.query<{ text: string }>(
    `select coalesce(string_agg(t.note || ' ' || t.issued_by, ' '), '') || ' ' ||
            coalesce((select string_agg(o.action || ' ' || o.result::text || ' ' || encode(o.request_digest, 'base64'), ' ') from mandu.operations o where o.user_id = $2), '') as text
     from mandu.agent_tokens t where t.device_id = $1`,
    [dev3Id, t.ai.user.id],
  );
  for (const secret of [first, second, first.slice(10), second.slice(10), hashText(first), hashText(second), 'mandu_agt_']) expect(dump.rows[0]!.text, secret).not.toContain(secret);
  const operations = await owner.query<{ action: string; device_id: string | null }>("select action, device_id from mandu.operations where user_id = $1 and action = 'rotate_agent_token'", [t.ai.user.id]);
  expect(operations.rows).toEqual([{ action: 'rotate_agent_token', device_id: dev3Id }, { action: 'rotate_agent_token', device_id: dev3Id }, { action: 'rotate_agent_token', device_id: dev3Id }]);
});

test('동시에 온 교체 두 건은 다음 토큰을 하나만 남기고, 끊은 서버와 끝난 토큰은 교체하지 못한다. 운영자가 발급한 토큰도 같은 방식으로 교체된다', async () => {
  const t = await team();
  const dev3 = await enroll(t.lead, t.ai, { name: 'dev3' });
  expect(await statusOf(dev3.token)).toBe(200);
  const dev3Id = (await owner.query<{ id: string }>('select id from mandu.agent_devices where public_id = $1', [dev3.device.id])).rows[0]!.id;
  const hostId = await addAgentDevice(owner, t.ai.user.id);
  const liveOn = (device: string) => count('mandu.agent_tokens where device_id = $1 and revoked_at is null', [device]);

  // 같은 서버의 두 세션이 잠금 없이 동시에 교체해도(공유 홈처럼 잠금 파일이 듣지 않는 경우) 서버에는 지금 것과 다음 것 둘만 남는다.
  const pair = [newAgentToken(), newAgentToken()];
  const both = await Promise.all(pair.map((next) => rotate(dev3.token, next)));
  expect(both.map((response) => response.status())).toEqual([201, 201]);
  expect(await liveOn(dev3Id)).toBe(2);
  const unused = await owner.query<{ token_hash: Buffer }>('select token_hash from mandu.agent_tokens where device_id = $1 and revoked_at is null and first_used_at is null', [dev3Id]);
  expect(unused.rows).toHaveLength(1);
  const winner = pair.find((token) => agentTokenHash(token)!.equals(unused.rows[0]!.token_hash))!;
  const loser = pair.find((token) => token !== winner)!;
  // 진 쪽의 토큰이 파일에 들어갔다면 그 서버는 401을 받는다. 이긴 쪽을 쓰면 옛 토큰이 끝난다.
  expect(await statusOf(loser)).toBe(401);
  expect(await statusOf(dev3.token)).toBe(200);
  expect(await statusOf(winner)).toBe(200);
  expect(await statusOf(dev3.token)).toBe(401);

  // DB 함수는 인증이 끝난 뒤에 지금 토큰이 아직 살아 있는지 다시 본다. 인증과 교체 사이에 끝난 토큰으로는 새 토큰을 얻지 못한다.
  const call = (scope: Parameters<typeof withScope>[1], current: string, next: string) =>
    withScope(app, { access: 'write', ...scope }, (tx) => tx.query('select mandu.rotate_agent_token($1, $2)', [agentTokenHash(current), agentTokenHash(next)])).then(
      () => 'ok',
      (error: { code?: string; message?: string }) => `${error.code}:${error.message}`,
    );
  const worker = { userId: t.ai.user.id, deviceId: dev3Id, channel: 'worker' as const };
  const denied = 'MD403:Not found or not allowed';
  // 끝난 옛 토큰의 지문.
  expect(await call(worker, dev3.token, newAgentToken())).toBe(denied);
  // 한 번도 쓰지 않은 토큰의 지문(인증을 지난 적이 없다).
  const pending = newAgentToken();
  expect(await call(worker, winner, pending)).toBe('ok');
  expect(await call(worker, pending, newAgentToken())).toBe(denied);
  // 다른 서버의 범위에서 이 서버의 토큰을, 이 서버의 범위에서 다른 서버의 토큰을.
  expect(await call({ ...worker, deviceId: hostId }, winner, newAgentToken())).toBe(denied);
  expect(await call(worker, t.ai.token, newAgentToken())).toBe(denied);
  // 서버 번호가 없는 범위, 브라우저 세션의 길, 사람 계정, 다른 AI 계정.
  expect(await call({ userId: t.ai.user.id, channel: 'worker' }, winner, newAgentToken())).toBe(denied);
  expect(await call({ userId: t.ai.user.id, deviceId: dev3Id }, winner, newAgentToken())).toBe('MD400:session.read_only');
  expect(await call({ userId: t.lead.user.id, deviceId: dev3Id, channel: 'worker' }, winner, newAgentToken())).toBe(denied);
  const other = await team();
  expect(await call({ userId: other.ai.user.id, deviceId: dev3Id, channel: 'worker' }, winner, newAgentToken())).toBe(denied);
  expect(await liveOn(dev3Id)).toBe(2);

  // 운영자가 교체하는 동안처럼 쓰는 토큰이 이미 둘이면 셋째를 만들지 않는다. 거절된 교체는 아무것도 바꾸지 않는다.
  const issued = await issueAgentToken(migratorDb, t.ai.user.publicId, '운영자 교체');
  expect(issued.deviceName).toBe('dev-host');
  const limited = await rotate(t.ai.token, newAgentToken());
  expect(limited.status()).toBe(400);
  expect((await limited.json()).message).toBe('agent.token_limit');
  expect(await liveOn(hostId)).toBe(2);
  expect(await revokeAgentTokens(migratorDb, t.ai.user.publicId, issued.tokenId)).toBe(1);
  // 운영자가 발급한 토큰(처음부터 쓰던 토큰으로 들어간다)도 같은 방식으로 교체된다. dev-host 서버의 토큰이 그렇다.
  const hostNext = newAgentToken();
  const hostRotated = await rotate(t.ai.token, hostNext);
  expect(hostRotated.status(), await hostRotated.text()).toBe(201);
  expect(await liveOn(hostId)).toBe(2);
  expect(await statusOf(t.ai.token)).toBe(200);
  expect(await statusOf(hostNext)).toBe(200);
  expect([await statusOf(t.ai.token), await statusOf(issued.token)]).toEqual([401, 401]);
  expect(await liveOn(hostId)).toBe(1);

  // 교체로 잇는 수명에는 끝이 있다: 사람이 마지막으로 이 서버에 토큰을 놓은 때에서 180일.
  // 끝이 가까우면 다음 토큰의 만료가 30일이 아니라 끝에 맞춰지고, 바꿔도 늘어나는 것이 없으면 거절해 다시 붙이라고 알린다. 교체로 만든 토큰은 시작을 미루지 못한다.
  const age = (days: number) => owner.query('update mandu.agent_tokens set created_at = now() - make_interval(days => $2) where device_id = $1 and not via_rotation', [hostId, days]);
  const expireIn = (token: string, days: number) => owner.query('update mandu.agent_tokens set expires_at = now() + make_interval(days => $2) where token_hash = $1', [createHash('sha256').update(token).digest(), days]);
  expect(await count('mandu.agent_tokens where device_id = $1 and via_rotation', [hostId])).toBe(1);
  // 165일째, 지금 토큰이 5일 남음: 다음 토큰은 끝(15일 뒤)까지만 산다.
  await age(165);
  await expireIn(hostNext, 5);
  const cappedNext = newAgentToken();
  const capped = await rotate(hostNext, cappedNext);
  expect(capped.status(), await capped.text()).toBe(201);
  const left = (Date.parse((await capped.json()).token.expiresAt) - Date.now()) / 86_400_000;
  expect(left).toBeGreaterThan(14.9);
  expect(left).toBeLessThan(15.1);
  expect(await statusOf(cappedNext)).toBe(200);
  // 끝에 맞춰진 토큰으로는 더 바꾸지 못한다. 만료만 같은 토큰을 되풀이해 만들지 않는다. 거절해도 지금 토큰은 그대로 쓴다.
  const before = await count('mandu.agent_tokens where device_id = $1', [hostId]);
  const due = await rotate(cappedNext, newAgentToken());
  expect(due.status()).toBe(400);
  expect((await due.json()).message).toBe('agent.reattach_due');
  expect(await count('mandu.agent_tokens where device_id = $1', [hostId])).toBe(before);
  expect(await statusOf(cappedNext)).toBe(200);

  // 끊은 서버: 지금 토큰과 쓰지 않은 다음 토큰이 모두 끝나고 교체도 401이다. 다른 서버는 그대로다.
  expect((await disconnect(t.lead, dev3.device.id)).status()).toBe(200);
  await expectError(await rotate(winner, newAgentToken()), 401, 'unauthenticated');
  expect([await statusOf(winner), await statusOf(pending), await statusOf(cappedNext)]).toEqual([401, 401, 200]);
  expect(await liveOn(dev3Id)).toBe(0);
  // AI의 브라우저 세션과 사람의 세션으로는 교체 경로를 쓸 수 없다(토큰만 받는다).
  for (const context of [t.ai.browser, t.lead.context]) {
    const response = await context.post('/worker/v1/device/token', { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { tokenHash: hashText(newAgentToken()) } } });
    await expectError(response, 401, 'unauthenticated');
  }
});

test('서버는 AI마다 5대, 열린 코드는 3개까지이고, 이름은 1자에서 40자이며 끊지 않은 서버끼리 겹치지 않는다. 같은 이름의 새 코드는 앞의 코드를 취소한다', async () => {
  const t = await team();
  const reasonOf = async (response: APIResponse): Promise<string> => {
    await expectError(response, 400, 'invalid_request');
    return (await response.json()).message as string;
  };
  // 이름: 비었거나, 길거나, 제어 문자가 있거나, 이미 쓰는 이름(대소문자만 다른 것 포함)이면 고정된 사유로 거절한다.
  for (const name of ['   ', 'x'.repeat(41), 'dev\n3', 'dev\u007f3']) expect(await reasonOf(await createCode(t.lead, t.ai.user.publicId, { name })), JSON.stringify(name)).toBe('agent.device_name');
  expect(await reasonOf(await createCode(t.lead, t.ai.user.publicId, { name: 'DEV-HOST' }))).toBe('agent.device_name_taken');
  expect((await createCode(t.lead, t.ai.user.publicId, { name: 'x'.repeat(40) })).status()).toBe(201);
  await owner.query('update mandu.agent_enrollments set canceled_at = now() where user_id = $1', [t.ai.user.id]);

  // 같은 이름으로 코드를 다시 만들면 앞의 코드는 쓸 수 없다. 열린 코드는 하나다.
  const old = await codeFor(t.lead, t.ai, { name: 'dev3' });
  const current = await codeFor(t.lead, t.ai, { name: 'Dev3' });
  await expectError(await redeem(old.code, newAgentToken()), 401, 'unauthenticated');
  expect((await agentOf(t.lead, t.ai)).enrollments.map((item) => item.id)).toEqual([current.id]);

  // 열린 코드는 3개까지다. 하나를 취소하면 다시 만들 수 있다.
  await codeFor(t.lead, t.ai, { name: 'dev4' });
  const fifth = await codeFor(t.lead, t.ai, { name: 'dev5' });
  expect(await reasonOf(await createCode(t.lead, t.ai.user.publicId, { name: 'dev6' }))).toBe('agent.enrollment_limit');
  expect((await write(t.lead.context, `/api/v1/enrollments/${fifth.id}/cancel`)).status()).toBe(200);
  // 취소는 두 번 해도 같은 결과다.
  expect((await write(t.lead.context, `/api/v1/enrollments/${fifth.id}/cancel`)).status()).toBe(200);
  await owner.query('update mandu.agent_enrollments set canceled_at = now() where user_id = $1 and used_at is null', [t.ai.user.id]);

  // 서버는 5대까지다(dev-host 포함). 열린 새 서버 코드도 함께 센다.
  for (const name of ['s2', 's3', 's4']) await enroll(t.lead, t.ai, { name });
  await codeFor(t.lead, t.ai, { name: 's5' });
  expect(await reasonOf(await createCode(t.lead, t.ai.user.publicId, { name: 's6' }))).toBe('agent.device_limit');
  // 붙어 있는 서버를 다시 붙이는 코드는 대수를 늘리지 않으므로 만들 수 있다.
  const devices = (await agentOf(t.lead, t.ai)).devices;
  expect((await createCode(t.lead, t.ai.user.publicId, { deviceId: devices[1]!.id })).status()).toBe(201);
  // 하나를 끊으면 자리가 난다.
  expect((await disconnect(t.lead, devices[2]!.id)).status()).toBe(200);
  const s6 = await codeFor(t.lead, t.ai, { name: 's6' });
  expect(await count('mandu.agent_devices where user_id = $1 and disconnected_at is null', [t.ai.user.id])).toBe(3);
  // 운영자 명령으로도 5대를 넘기지 못한다.
  await owner.query('update mandu.agent_enrollments set canceled_at = now() where user_id = $1 and used_at is null', [t.ai.user.id]);
  await issueAgentToken(migratorDb, t.ai.user.publicId, '', 's7');
  await issueAgentToken(migratorDb, t.ai.user.publicId, '', 's8');
  await expect(issueAgentToken(migratorDb, t.ai.user.publicId, '', 's9')).rejects.toThrow(/five servers/);
  // 그사이 5대가 찼으면 미리 만들어 둔 코드로도 붙지 못한다.
  await owner.query('update mandu.agent_enrollments set canceled_at = null where public_id = $1', [s6.id]);
  await expectError(await redeem(s6.code, newAgentToken()), 401, 'unauthenticated');
  expect(await count('mandu.agent_devices where user_id = $1 and disconnected_at is null', [t.ai.user.id])).toBe(5);
});

test('워커 주소로 쓴 이력과 요청 번호 기록에는 그 요청을 보낸 서버가 남고, 사람의 세션으로 쓴 것에는 남지 않는다', async () => {
  const t = await team();
  const dev3 = await enroll(t.lead, t.ai, { name: 'dev3' });
  const idOf = async (publicId: string) => (await owner.query<{ id: string }>('select id from mandu.agent_devices where public_id = $1', [publicId])).rows[0]!.id;
  const dev3Id = await idOf(dev3.device.id);
  const hostId = await addAgentDevice(owner, t.ai.user.id);

  // 같은 AI 계정이 두 서버에서 쓴다. 본문이나 헤더에 서버를 적어 보내도 바뀌지 않는다.
  const created = await dev3.worker.post(`/worker/v1/projects/${t.project.publicId}/tasks`, {
    headers: { 'x-mandu-device': hostId },
    data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { title: 'dev3에서 등록한 업무', ownerId: t.ai.user.publicId } },
  });
  expect(created.status(), await created.text()).toBe(201);
  const task = (await created.json()).task as { id: string; version: number };
  const started = await t.ai.worker.patch(`/worker/v1/tasks/${task.id}`, { data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params: { status: 'active' } } });
  expect(started.status(), await started.text()).toBe(200);
  const renamed = await t.lead.context.patch(`/api/v1/tasks/${task.id}`, {
    headers: { origin: apiUrl },
    data: { update: { operationId: randomUUID(), expectedVersion: (await started.json()).task.version }, params: { title: '사람이 고친 제목' } },
  });
  expect(renamed.status(), await renamed.text()).toBe(200);

  const changes = await owner.query<{ changes: Record<string, unknown>; changed_by: string; device_id: string | null }>(
    'select c.changes, c.changed_by, c.device_id from mandu.task_changes c join mandu.tasks k on k.id = c.task_id where k.public_id = $1 order by c.id',
    [task.id],
  );
  expect(changes.rows.map((row) => [Object.keys(row.changes).filter((key) => ['created', 'status', 'title'].includes(key))[0], row.changed_by, row.device_id])).toEqual([
    ['created', t.ai.user.id, dev3Id],
    ['status', t.ai.user.id, hostId],
    ['title', t.lead.user.id, null],
  ]);
  const operations = await owner.query<{ action: string; device_id: string | null }>('select action, device_id from mandu.operations where user_id = any($1::bigint[]) and action in ($2, $3) order by created_at', [
    [t.ai.user.id, t.lead.user.id],
    'create_task',
    'update_task',
  ]);
  expect(operations.rows.map((row) => [row.action, row.device_id])).toEqual([['create_task', dev3Id], ['update_task', hostId], ['update_task', null]]);

  // 업무 상세의 이력에는 그 변경을 보낸 서버의 이름만 실린다. 사람이 브라우저로 한 변경은 비어 있다.
  // 같은 프로젝트의 구성원이면 누구에게나 같은 값이다. 서버가 알려 준 호스트, 명령의 버전, 서버 번호는 실리지 않는다.
  const member = await human('다른 구성원');
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, member.user.id]);
  for (const response of [await t.lead.context.get(`/api/v1/tasks/${task.id}`), await member.context.get(`/api/v1/tasks/${task.id}`), await t.ai.worker.get(`/worker/v1/tasks/${task.id}`)]) {
    expect(response.status(), await response.text()).toBe(200);
    const history = (await response.json()).task.history as Array<Record<string, unknown>>;
    expect(history.map((item) => [item.by, item.device])).toEqual([
      [t.lead.user.displayName, null],
      [t.ai.user.displayName, 'dev-host'],
      [t.ai.user.displayName, 'dev3'],
    ]);
    for (const item of history) expect(Object.keys(item).sort()).toEqual(['at', 'by', 'byKind', 'changes', 'device', 'requestedBy', 'requestedByKind', 'version']);
    const text = await response.text();
    for (const hidden of ['dev3.internal', '0.0.0+test', dev3.device.id, 'reportedHost']) expect(text, hidden).not.toContain(hidden);
  }

  // 그림을 붙인 이력에도 서버가 남는다.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const attached = await dev3.worker.post(`/worker/v1/tasks/${task.id}/files`, { params: { name: '화면.png' }, headers: { 'content-type': 'image/png' }, data: png });
  expect(attached.status(), await attached.text()).toBe(201);
  const last = await owner.query<{ device_id: string | null }>('select c.device_id from mandu.task_changes c join mandu.tasks k on k.id = c.task_id where k.public_id = $1 order by c.id desc limit 1', [task.id]);
  expect(last.rows[0]!.device_id).toBe(dev3Id);
  // 서버를 끊어도 그 서버가 한 일의 기록은 남는다.
  expect((await disconnect(t.lead, dev3.device.id)).status()).toBe(200);
  expect(await count('mandu.task_changes where device_id = $1', [dev3Id])).toBe(2);
  // 끊은 서버의 이름도 이력에 그대로 보인다. 그때 어느 서버였는지가 기록의 뜻이다.
  const after = (await (await t.lead.context.get(`/api/v1/tasks/${task.id}`)).json()).task.history as Array<{ device: string | null }>;
  expect(after.map((item) => item.device)).toEqual(['dev3', null, 'dev-host', 'dev3']);
});

test('운영자 명령은 등록 코드를 한 번만 내보내거나 본인만 읽는 파일에 쓰고, 서버를 보여 주고 끊으며, 한 서버의 토큰 교체가 다른 서버를 끊지 않는다', async () => {
  const t = await team();
  const run = async (command: (connection: typeof migratorDb, args: string[], print: (line: string) => void) => Promise<void>, ...args: string[]) => {
    const lines: string[] = [];
    await command(migratorDb, args, (line) => lines.push(line));
    return lines.join('\n');
  };
  const name = t.ai.user.publicId;

  // 코드는 마지막 줄로 한 번만 나온다. 그 코드로 새 서버가 붙고, 운영자가 만든 코드라 붙인 사람은 비어 있다.
  const shown = await run(runEnrollCodeCommand, name, '--name', 'dev3');
  const printed = shown.split('\n').filter((line) => line.includes('mandu_enr_'));
  expect(printed).toHaveLength(1);
  expect(printed[0]).toMatch(/^mandu_enr_[A-Za-z0-9_-]{43}$/);
  expect(shown.split('\n').at(-1)).toBe(printed[0]);
  const dev3 = newAgentToken();
  const enrolled = await redeem(printed[0]!, dev3);
  expect(enrolled.status(), await enrolled.text()).toBe(201);
  expect((await owner.query<{ enrolled_by: string | null }>('select enrolled_by from mandu.agent_devices where public_id = $1', [(await enrolled.json()).device.id])).rows[0]!.enrolled_by).toBeNull();
  expect(await statusOf(dev3)).toBe(200);

  // --out을 주면 파일에만 쓴다(0600). 화면에는 나오지 않는다. --device는 붙어 있는 서버를 다시 붙이는 코드다.
  const folder = join(mkdtempSync(join(tmpdir(), 'mandu-enroll-')), 'config');
  const file = join(folder, 'enroll.code');
  const quiet = await run(runEnrollCodeCommand, name, '--device', 'DEV3', '--out', file);
  expect(quiet).not.toContain('mandu_enr_');
  expect(quiet).toContain(file);
  expect(quiet).toContain('다시 붙이기');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  const dev3Again = newAgentToken();
  expect((await redeem(readFileSync(file, 'utf8').trim(), dev3Again)).status()).toBe(201);
  expect([await statusOf(dev3), await statusOf(dev3Again)]).toEqual([401, 200]);

  // 사용법이 틀리면 아무것도 만들지 않는다: 둘 다 주거나 둘 다 없거나, 상대 경로, 모르는 옵션, 인수로 준 코드.
  const before = await count('mandu.agent_enrollments where user_id = $1', [t.ai.user.id]);
  for (const args of [[name], [name, '--name', 'a', '--device', 'b'], [name, '--name', 'a', '--out', 'code.txt'], [name, '--name'], [name, '--code', newEnrollmentCode()], [name, newEnrollmentCode()], []]) {
    await expect(run(runEnrollCodeCommand, ...args)).rejects.toBeInstanceOf(UsageError);
  }
  await expect(run(runEnrollCodeCommand, t.lead.user.publicId, '--name', 'x')).rejects.toThrow(/No such AI teammate account/);
  await expect(run(runEnrollCodeCommand, name, '--device', 'nowhere')).rejects.toThrow(/No such connected server/);
  expect(await count('mandu.agent_enrollments where user_id = $1', [t.ai.user.id])).toBe(before);
  // 앱 계정으로는 실행할 수 없다.
  await expect(runEnrollCodeCommand(appDb, [name, '--name', 'x'], () => undefined)).rejects.toThrow(/permission denied/);
  await expect(runDeviceCommand(appDb, ['list'], () => undefined)).rejects.toThrow(/permission denied/);
  await expect(runDeviceCommand(appDb, ['disconnect', name, 'dev3'], () => undefined)).rejects.toThrow(/permission denied/);

  // 토큰 발급은 서버 이름을 받는다. --replace는 같은 서버의 옛 토큰만 회수하고 다른 서버의 토큰은 그대로 둔다.
  const hostFile = join(folder, 'agent.token');
  const replaced = await run(runTokenCommand, 'issue', name, '--out', hostFile, '--replace');
  expect(replaced).toContain('서버: dev-host');
  expect(replaced).toContain('회수한 이전 토큰: 1개');
  expect([await statusOf(t.ai.token), await statusOf(readFileSync(hostFile, 'utf8').trim()), await statusOf(dev3Again)]).toEqual([401, 200, 200]);
  const otherFile = join(folder, 'dev9.token');
  expect(await run(runTokenCommand, 'issue', name, '--out', otherFile, '--device', 'dev9', '--replace')).toContain('회수한 이전 토큰: 0개');
  expect([await statusOf(readFileSync(otherFile, 'utf8').trim()), await statusOf(readFileSync(hostFile, 'utf8').trim()), await statusOf(dev3Again)]).toEqual([200, 200, 200]);

  // 목록에는 번호, 이름, 상태가 나오고 토큰이나 지문은 없다.
  const listed = await run(runDeviceCommand, 'list', name);
  for (const text of ['dev-host', 'dev3', 'dev9', '사용 중', 'dev3.internal']) expect(listed).toContain(text);
  expect(listed).not.toMatch(/mandu_agt_|mandu_enr_/);
  expect((await listAgentDevices(migratorDb, name)).map((device) => [device.name, device.state]).sort()).toEqual([['dev-host', 'live'], ['dev3', 'live'], ['dev9', 'live']]);

  // 끊기: 그 서버만 끝난다. 없는 서버는 끊지 않았다고 알린다.
  expect(await run(runDeviceCommand, 'disconnect', name, 'dev3')).toContain('끊었습니다');
  expect([await statusOf(dev3Again), await statusOf(readFileSync(hostFile, 'utf8').trim())]).toEqual([401, 200]);
  expect(await run(runDeviceCommand, 'disconnect', name, 'dev3')).toContain('그런 서버가 없습니다');
  expect(await run(runDeviceCommand, 'list', name)).toContain('끊음');
  for (const args of [['disconnect', name], ['disconnect'], ['remove', name, 'dev3'], []]) await expect(run(runDeviceCommand, ...args)).rejects.toBeInstanceOf(UsageError);
});

test('021을 적용하기 전에 발급한 토큰은 dev-host 서버로 옮겨져 그대로 인증되고, 끝난 토큰만 있던 계정의 서버는 끊은 상태로 생긴다', async () => {
  // 020까지만 적용한 새 DB를 만들어 토큰을 넣고, 그 위에 지금의 마이그레이션을 적용한다.
  const name = `mandu_migration_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const superuser = createPool({ ...superuserDb, database: 'postgres', max: 1 });
  await superuser.query(`create database ${name} owner mandu_migrator`);
  await superuser.query(`revoke all on database ${name} from public`);
  await superuser.query(`grant connect on database ${name} to mandu_app`);
  const scratchOwner = createPool({ ...migratorDb, database: name, max: 1 });
  const scratchApp = createPool({ ...appDb, database: name, max: 1 });
  try {
    const folder = fileURLToPath(new URL('../../packages/db/migrations/', import.meta.url));
    const files = readdirSync(folder).filter((file) => file.endsWith('.sql')).sort();
    const old = files.filter((file) => file < '021');
    expect(old).toHaveLength(20);
    await scratchOwner.query('create schema mandu_migrations; create table mandu_migrations.applied (name text primary key, checksum text not null, applied_at timestamptz not null default now())');
    for (const file of old) {
      const sql = readFileSync(join(folder, file), 'utf8');
      await scratchOwner.query(sql);
      await scratchOwner.query('insert into mandu_migrations.applied (name, checksum) values ($1, $2)', [file, createHash('sha256').update(sql).digest('hex')]);
    }

    const person = (await scratchOwner.query<{ id: string }>("insert into mandu.users (issuer, subject, display_name) values ('https://login.test', 'lead', '책임지는 사람') returning id")).rows[0]!.id;
    const addAgent = async (subject: string) =>
      (await scratchOwner.query<{ id: string }>("insert into mandu.users (issuer, subject, display_name, kind, managed_by) values ('urn:mandu:dev-host:agent', $1, $1, 'agent', $2) returning id", [subject, person])).rows[0]!.id;
    const [claude, retired, unused] = [await addAgent('claude'), await addAgent('retired'), await addAgent('unused')];
    const addToken = async (userId: string, set = '') => {
      const token = newAgentToken();
      await scratchOwner.query("insert into mandu.agent_tokens (token_hash, user_id, note, expires_at, created_at) values ($1, $2, '020의 토큰', now() + interval '20 days', now() - interval '10 days')", [agentTokenHash(token), userId]);
      if (set !== '') await scratchOwner.query(`update mandu.agent_tokens set ${set} where token_hash = $1`, [agentTokenHash(token)]);
      return token;
    };
    // 같은 이전 설치에 이미 대기 중인 리뷰도 둔다. 새 알림을 설치해도 이 업무는 결정함에만 남아야 한다.
    const project = await addProject(scratchOwner, '이전 프로젝트', person, { [claude]: 'member' });
    const before = await scratchOwner.query<{ id: string }>(
      `insert into mandu.tasks (project_id, title, owner_id, created_by, status, step_position, submitted_by, result, position)
       values ($1, '이전 리뷰', $2, $2, 'review', 3, $2, '검토할 내용', 1) returning id`,
      [project.id, claude],
    );
    await scratchOwner.query('select mandu_private.set_default_steps($1, $2, false)', [before.rows[0]!.id, project.id]);

    // 살아 있는 토큰 둘과 회수한 토큰 하나를 가진 계정, 끝난 토큰만 가진 계정, 토큰이 없는 계정.
    const [live, second, revoked] = [await addToken(claude), await addToken(claude), await addToken(claude, 'revoked_at = now()')];
    const dead = [await addToken(retired, "expires_at = now() - interval '1 day'"), await addToken(retired, "last_used_at = now() - interval '15 days'")];
    // 020에서는 살아 있는 토큰이 인증된다.
    expect((await scratchApp.query('select user_id from mandu.find_agent_token($1)', [agentTokenHash(live)])).rowCount).toBe(1);

    expect((await migrate({ ...migratorDb, database: name })).applied).toEqual(files.filter((file) => file >= '021'));

    await withScope(scratchApp, { userId: person }, async (tx) => {
      const check = await tx.query('select mandu.my_decision_count() as waiting, mandu.my_notifications(0) as notices');
      expect(check.rows).toEqual([{ waiting: 1, notices: { count: 0, items: [] } }]);
    });

    // 같은 토큰이 그대로 인증되고, dev-host라는 이름의 서버에 묶여 있다.
    for (const token of [live, second]) {
      const found = await findAgentToken(scratchApp, agentTokenHash(token)!);
      expect(found).toMatchObject({ id: claude, displayName: 'claude', deviceName: 'dev-host' });
    }
    for (const token of [revoked, ...dead]) expect(await findAgentToken(scratchApp, agentTokenHash(token)!)).toBeNull();
    // 두 토큰을 번갈아 써도 서로를 끝내지 않는다(이미 쓰던 토큰으로 옮겼다).
    expect(await findAgentToken(scratchApp, agentTokenHash(live)!)).not.toBeNull();
    expect(await findAgentToken(scratchApp, agentTokenHash(second)!)).not.toBeNull();

    const devices = await scratchOwner.query<{ user_id: string; name: string; enrolled_by: string; disconnected: boolean; tokens: string; unset: string }>(
      `select d.user_id, d.name, d.enrolled_by, d.disconnected_at is not null as disconnected,
              (select count(*) from mandu.agent_tokens t where t.device_id = d.id) as tokens,
              (select count(*) from mandu.agent_tokens t where t.device_id = d.id and t.first_used_at is distinct from t.created_at) as unset
       from mandu.agent_devices d order by d.user_id`,
    );
    expect(devices.rows).toEqual([
      { user_id: claude, name: 'dev-host', enrolled_by: person, disconnected: false, tokens: '3', unset: '0' },
      { user_id: retired, name: 'dev-host', enrolled_by: person, disconnected: true, tokens: '2', unset: '0' },
    ]);
    expect(unused).not.toBe(claude);
    expect((await scratchOwner.query('select 1 from mandu.agent_tokens where device_id is null')).rowCount).toBe(0);
    // 옮긴 뒤에도 운영자의 발급이 같은 서버에 붙는다. 끊긴 서버만 있던 계정에는 새 서버가 생긴다.
    const issued = await issueAgentToken({ ...migratorDb, database: name }, 'retired');
    expect((await findAgentToken(scratchApp, agentTokenHash(issued.token)!))?.deviceName).toBe('dev-host');
    expect((await scratchOwner.query('select 1 from mandu.agent_devices where user_id = $1', [retired])).rowCount).toBe(2);
    // 이력의 서버 칸은 이미 있던 행에 비어 있고, 서버를 걸지 않은 쓰기에도 비어 있다.
    expect((await scratchOwner.query("select 1 from information_schema.columns where table_schema = 'mandu' and column_name = 'device_id' and table_name in ('task_changes', 'operations')")).rowCount).toBe(2);
  } finally {
    await scratchOwner.end();
    await scratchApp.end();
    await superuser.query(`drop database ${name} with (force)`);
    await superuser.end();
  }
});
