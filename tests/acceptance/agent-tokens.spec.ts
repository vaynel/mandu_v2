import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { AGENT_TOKEN_PREFIX, createPool, issueAgentToken, listAgentTokens, newAgentToken, type Pool, revokeAgentTokens, runTokenCommand, setAccountRights, setAgentManager, type Transaction, UsageError, withScope } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb } from './env.js';
import { addAgentToken, addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, write } from './http.js';

/* AI 팀원 토큰과 워커 주소(/worker/v1), 읽기만 되는 AI의 브라우저 세션.
   - 토큰이 없거나 틀렸거나 끝났거나 회수됐으면 밖에서 구분할 수 없는 같은 401이다.
   - 워커 주소는 쿠키로 인증되지 않고, /api/v1은 토큰으로 인증되지 않는다.
   - 워커 주소로도 프로젝트 사이의 분리와 AI 팀원의 권한 규칙은 그대로다. 워커 주소에 없는 동작은 부를 수 없다.
   - AI 팀원의 브라우저 세션으로는 읽기만 된다. 사람의 세션은 전과 같다.
   다른 시험과 계정을 함께 쓰지 않는다. */

let owner: Pool;
let app: Pool;
const contexts: APIRequestContext[] = [];
const secret = apiServerEnv.MANDU_SESSION_SECRET!;

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
  app = createPool({ ...appDb, max: 2 });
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
  /** 세션 쿠키로 부르는 연결. */
  context: APIRequestContext;
}

interface Agent {
  user: SeededUser;
  token: string;
  /** 토큰으로 워커 주소를 부르는 연결. 쿠키는 싣지 않는다. */
  worker: APIRequestContext;
  /** 읽기만 되는 브라우저 세션의 연결. 토큰은 싣지 않는다. */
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
  carol: Human;
  ai: Agent;
}

async function team(name = '토큰 시험'): Promise<Team> {
  const [lead, carol] = await Promise.all([human('소유자'), human('팀원 캐럴')]);
  const ai = await agent('Claude', lead);
  const project = await addProject(owner, `${name} ${randomUUID().slice(0, 8)}`, lead.user.id, { [carol.user.id]: 'member', [ai.user.id]: 'member' });
  return { project, lead, carol, ai };
}

interface Task {
  id: string;
  title: string;
  version: number;
  status: string;
  result: string;
  stepPosition: number | null;
  steps: Array<{ key: string; shape: 'step' | 'gate' }>;
  owner: { id: string; kind: string } | null;
  canEdit: boolean;
  canAdvance: boolean;
  files: Array<{ id: string; name: string; uploadedByKind: string }>;
  history: Array<{ by: string | null; byKind: string | null; requestedByKind: string | null; changes: Record<string, unknown> }>;
  changeRequests: Array<{ id: string; state: string; canDecide: boolean; canReject: boolean; canCancel: boolean; decidedByKind: string | null }>;
}

async function taskOf(response: APIResponse, status = 200): Promise<Task> {
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json()).task as Task;
}

const createByHuman = async (who: Human, project: SeededProject, params: Record<string, unknown>) =>
  taskOf(await write(who.context, `/api/v1/projects/${project.publicId}/tasks`, { result: '시험용 작업 결과', ...params }), 201);
const createByAgent = async (who: Agent, project: SeededProject, params: Record<string, unknown>) =>
  taskOf(await write(who.worker, `/worker/v1/projects/${project.publicId}/tasks`, params), 201);

/** 워커 주소의 업무 고치기. 출처 헤더를 싣지 않는다(브라우저가 아닌 프로세스가 부르는 것처럼). */
const patchByAgent = (who: Agent, task: { id: string; version: number }, params: Record<string, unknown>, operationId: string = randomUUID()) =>
  who.worker.patch(`/worker/v1/tasks/${task.id}`, { data: { update: { operationId, expectedVersion: task.version }, params } });
const patchByHuman = (who: Human, task: { id: string; version: number }, params: Record<string, unknown>) =>
  who.context.patch(`/api/v1/tasks/${task.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params } });

const atGate = (task: Task) => task.stepPosition !== null && task.steps[task.stepPosition - 1]!.shape === 'gate';

/** 사람이 자기 업무를 시작해 다음 판단 단계까지 넘긴다. */
async function toGateByHuman(who: Human, task: Task): Promise<Task> {
  let current = await taskOf(await patchByHuman(who, task, task.status === 'todo' ? { status: 'active' } : { step: 'next' }));
  while (!atGate(current)) current = await taskOf(await patchByHuman(who, current, { step: 'next' }));
  return current;
}

const reasonOf = async (response: APIResponse): Promise<string> => {
  await expectError(response, 400, 'invalid_request');
  return (await response.json()).message as string;
};

/** 가장 작은 PNG 한 장(1×1). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const upload = (context: APIRequestContext, base: string, task: { id: string }, bytes: Buffer = PNG, type = 'image/png', headers: Record<string, string> = {}) =>
  context.post(`${base}/tasks/${task.id}/files`, { params: { name: '화면.png' }, headers: { 'content-type': type, ...headers }, data: bytes });

const tokenRow = async (token: string) =>
  (await owner.query<{ id: string; last_used_at: Date; revoked_at: Date | null }>('select id, last_used_at, revoked_at from mandu.agent_tokens where token_hash = $1', [createHash('sha256').update(token).digest()])).rows[0]!;

test('토큰이 없거나 틀렸거나 끝났거나 쓰지 않았거나 회수됐거나 계정이 멈췄으면, 밖에서 구분할 수 없는 같은 401로 거절한다', async () => {
  const t = await team();
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);

  // 토큰마다 상태만 다르게 만든다. 모두 같은 AI 계정이나 같은 조건의 계정에 속한다.
  const expired = await addAgentToken(owner, t.ai.user.id);
  await owner.query("update mandu.agent_tokens set expires_at = now() - interval '1 second' where id = $1", [(await tokenRow(expired)).id]);
  const unused = await addAgentToken(owner, t.ai.user.id);
  await owner.query("update mandu.agent_tokens set last_used_at = now() - interval '14 days 1 second' where id = $1", [(await tokenRow(unused)).id]);
  const revoked = await addAgentToken(owner, t.ai.user.id);
  await owner.query('update mandu.agent_tokens set revoked_at = now() where id = $1', [(await tokenRow(revoked)).id]);
  // 13일 동안 쓰지 않은 토큰은 아직 된다(경계가 반대로 걸리지 않았는지).
  const idle = await addAgentToken(owner, t.ai.user.id);
  await owner.query("update mandu.agent_tokens set last_used_at = now() - interval '13 days' where id = $1", [(await tokenRow(idle)).id]);
  expect((await (await contextWith(bearer(idle))).get('/worker/v1/me')).status()).toBe(200);

  const boss = await human('정지될 책임자');
  const orphaned = await agent('책임자가 정지된 AI', boss);
  await setAccountRights(migratorDb, boss.user.publicId, { disabled: true });
  const stopped = await agent('정지된 AI', t.lead);
  await setAccountRights(migratorDb, stopped.user.publicId, { disabled: true });
  const unmanaged = await agent('책임자 없는 AI', null);

  const real = t.ai.token;
  const cases: Array<[string, Record<string, string>]> = [
    ['토큰 없음', {}],
    ['틀린 토큰', bearer(newAgentToken())],
    ['만료된 토큰', bearer(expired)],
    ['14일 동안 쓰지 않은 토큰', bearer(unused)],
    ['회수한 토큰', bearer(revoked)],
    ['책임지는 사람이 정지된 AI의 토큰', bearer(orphaned.token)],
    ['정지된 AI의 토큰', bearer(stopped.token)],
    ['책임지는 사람이 없는 AI의 토큰', bearer(unmanaged.token)],
    // 형식이 조금이라도 다르면 찾지 않는다: 접두가 없거나, 방식이 다르거나, 뒤에 글자가 붙었거나, 대소문자가 다른 접두.
    ['접두가 없는 값', bearer(real.slice(AGENT_TOKEN_PREFIX.length))],
    ['Basic 방식', { authorization: `Basic ${real}` }],
    ['방식 없이 값만', { authorization: real }],
    ['뒤에 글자가 붙은 토큰', bearer(`${real}x`)],
    ['빈 토큰', { authorization: 'Bearer ' }],
    ['토큰 둘', { authorization: `Bearer ${real}, Bearer ${real}` }],
  ];
  const bodies = new Set<string>();
  for (const [label, headers] of cases) {
    const context = await contextWith(headers);
    for (const response of [
      await context.get('/worker/v1/me'),
      await context.get(`/worker/v1/projects/${t.project.publicId}/tasks`),
      await context.post(`/worker/v1/projects/${t.project.publicId}/tasks`, { data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { title: '토큰 없이 만든 업무' } } }),
    ]) {
      expect(response.status(), label).toBe(401);
      await expectError(response, 401, 'unauthenticated');
      bodies.add(await response.text());
      expect(response.headers()['www-authenticate'], label).toBeUndefined();
    }
  }
  // 어느 경우든 응답 본문이 글자 하나까지 같다.
  expect(bodies.size).toBe(1);
  // 토큰을 주소의 질의 값이나 본문으로 보내도 받지 않는다.
  const bare = await contextWith({});
  await expectError(await bare.get('/worker/v1/me', { params: { token: real, access_token: real } }), 401, 'unauthenticated');
  expect((await owner.query('select 1 from mandu.tasks where project_id = $1', [t.project.id])).rowCount).toBe(0);

  // 정지를 풀면 그 토큰이 다시 된다. 계정의 상태는 요청마다 다시 읽는다.
  await setAccountRights(migratorDb, boss.user.publicId, { disabled: false });
  expect((await orphaned.worker.get('/worker/v1/me')).status()).toBe(200);
});

test('워커 주소는 쿠키로 인증되지 않고, /api/v1은 토큰으로 인증되지 않는다', async () => {
  const t = await team();
  const task = await createByAgent(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });

  // 사람의 세션 쿠키와 AI의 세션 쿠키 모두 워커 주소에서는 로그인하지 않은 요청이다. 화면에서 보낸 것처럼 출처를 실어도 같다.
  for (const context of [t.lead.context, t.carol.context, t.ai.browser]) {
    await expectError(await context.get('/worker/v1/me'), 401, 'unauthenticated');
    await expectError(await context.get(`/worker/v1/tasks/${task.id}`), 401, 'unauthenticated');
    await expectError(await write(context, `/worker/v1/projects/${t.project.publicId}/tasks`, { title: '쿠키로 만든 업무' }), 401, 'unauthenticated');
    await expectError(await upload(context, '/worker/v1', task, PNG, 'image/png', { origin: apiUrl }), 401, 'unauthenticated');
  }
  // 토큰을 세션 쿠키의 자리에 넣어도 워커 주소와 /api/v1 어디에서도 인증되지 않는다.
  const asCookie = await contextWith({ cookie: `${SESSION_COOKIE}=${t.ai.token}` });
  await expectError(await asCookie.get('/worker/v1/me'), 401, 'unauthenticated');
  await expectError(await asCookie.get('/api/v1/me'), 401, 'unauthenticated');

  // 토큰으로는 /api/v1의 읽기도 쓰기도 되지 않는다. AI가 닿는 경로는 워커 주소에 등록한 것뿐이다.
  await expectError(await t.ai.worker.get('/api/v1/me'), 401, 'unauthenticated');
  await expectError(await t.ai.worker.get('/api/v1/projects'), 401, 'unauthenticated');
  await expectError(await t.ai.worker.get(`/api/v1/tasks/${task.id}`), 401, 'unauthenticated');
  expect((await t.ai.worker.get('/api/docs/json')).status()).toBe(401);
  await expectError(await write(t.ai.worker, `/api/v1/projects/${t.project.publicId}/tasks`, { title: '토큰으로 /api/v1에 만든 업무' }), 401, 'unauthenticated');
  expect((await owner.query('select title from mandu.tasks where project_id = $1', [t.project.id])).rows).toEqual([{ title: 'AI의 업무' }]);

  // 워커 주소는 다른 출처에 응답을 열어 주지 않는다. 미리 묻는 요청(OPTIONS)에도 허용 헤더가 없다.
  const preflight = await t.ai.worker.fetch('/worker/v1/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
  expect(preflight.ok()).toBe(false);
  const fromOtherSite = await t.ai.worker.get('/worker/v1/me', { headers: { origin: 'https://evil.example' } });
  for (const response of [preflight, fromOtherSite]) {
    expect(Object.keys(response.headers()).filter((name) => name.startsWith('access-control-'))).toEqual([]);
  }
});

test('토큰은 AI 팀원 계정에만, 운영자 계정으로만 발급되고 DB에는 지문만 남는다. 앱 계정은 발급도 조회도 할 수 없다', async () => {
  const t = await team();
  await owner.query('update mandu.agent_tokens set revoked_at = now() where user_id = $1', [t.ai.user.id]);

  // 사람 계정에는 발급할 수 없다. 명령도, 행을 직접 넣는 것도 거절된다.
  await expect(issueAgentToken(migratorDb, t.carol.user.publicId)).rejects.toThrow(/No such AI teammate account/);
  await expect(issueAgentToken(migratorDb, randomUUID())).rejects.toThrow(/No such AI teammate account/);
  await expect(addAgentToken(owner, t.carol.user.id)).rejects.toThrow(/agent_tokens_agent_fkey/);
  expect((await owner.query('select 1 from mandu.agent_tokens where user_id = $1', [t.carol.user.id])).rowCount).toBe(0);
  // 정지된 AI 계정에도 발급하지 않는다.
  const stopped = await agent('정지된 AI', t.lead);
  await setAccountRights(migratorDb, stopped.user.publicId, { disabled: true });
  await expect(issueAgentToken(migratorDb, stopped.user.publicId)).rejects.toThrow(/disabled/);

  // 앱 계정으로는 발급, 회수, 목록 조회, 표를 직접 읽고 쓰는 것이 모두 권한 오류다.
  await expect(issueAgentToken(appDb, t.ai.user.publicId)).rejects.toThrow(/permission denied/);
  await expect(revokeAgentTokens(appDb, t.ai.user.publicId)).rejects.toThrow(/permission denied/);
  await expect(listAgentTokens(appDb)).rejects.toThrow(/permission denied/);
  await expect(app.query('select * from mandu.agent_tokens')).rejects.toThrow(/permission denied/);
  await expect(addAgentToken(app, t.ai.user.id)).rejects.toThrow(/permission denied/);
  await expect(app.query('update mandu.agent_tokens set revoked_at = null')).rejects.toThrow(/permission denied/);
  // 사용자 범위를 걸어도 같다(행 보안의 정책이 없다).
  await expect(withScope(app, { userId: t.ai.user.id }, (tx) => tx.query('select 1 from mandu.agent_tokens'))).rejects.toThrow(/permission denied/);

  // 발급: 알아볼 수 있는 접두와 256비트의 무작위 값. 30일 뒤 끝난다.
  const issued = await issueAgentToken(migratorDb, t.ai.user.publicId, '시험 발급');
  expect(issued.token).toMatch(/^mandu_agt_[A-Za-z0-9_-]{43}$/);
  expect(issued.accountId).toBe(t.ai.user.publicId);
  const days = (issued.expiresAt.getTime() - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);
  expect((await (await contextWith(bearer(issued.token))).get('/worker/v1/me')).status()).toBe(200);

  // DB에는 원문이 없고 SHA-256 지문만 있다.
  const { rows } = await owner.query<{ row: string; token_hash: Buffer }>('select t::text as row, token_hash from mandu.agent_tokens t where t.public_id = $1', [issued.tokenId]);
  expect(rows[0]!.row).not.toContain(issued.token);
  expect(rows[0]!.row).not.toContain(issued.token.slice(AGENT_TOKEN_PREFIX.length));
  expect(rows[0]!.token_hash.equals(createHash('sha256').update(issued.token).digest())).toBe(true);
  const everything = await owner.query<{ dump: string }>("select coalesce(string_agg(t::text, ' '), '') as dump from mandu.agent_tokens t");
  expect(everything.rows[0]!.dump).not.toContain(issued.token.slice(AGENT_TOKEN_PREFIX.length));

  // 살아 있는 토큰은 계정마다 둘까지다(교체할 때 겹치는 동안). 셋째는 거절되고, 하나를 회수하면 다시 발급된다.
  const second = await issueAgentToken(migratorDb, t.ai.user.publicId);
  await expect(issueAgentToken(migratorDb, t.ai.user.publicId)).rejects.toThrow(/two live tokens/);
  expect(await revokeAgentTokens(migratorDb, t.ai.user.publicId, issued.tokenId)).toBe(1);
  await expectError(await (await contextWith(bearer(issued.token))).get('/worker/v1/me'), 401, 'unauthenticated');
  expect((await (await contextWith(bearer(second.token))).get('/worker/v1/me')).status()).toBe(200);
  const third = await issueAgentToken(migratorDb, t.ai.user.publicId);

  // 목록에는 번호와 상태만 나오고 값이나 지문은 없다.
  const listed = await listAgentTokens(migratorDb, t.ai.user.publicId);
  expect(listed.filter((token) => token.state === 'live').map((token) => token.tokenId).sort()).toEqual([second.tokenId, third.tokenId].sort());
  expect(listed.find((token) => token.tokenId === issued.tokenId)).toMatchObject({ state: 'revoked', note: '시험 발급', issuedBy: 'mandu_migrator' });
  expect(JSON.stringify(listed)).not.toMatch(/mandu_agt_|token_hash|tokenHash/);

  // 번호 없이 회수하면 그 계정의 토큰이 모두 끝난다. 다른 계정의 토큰은 그대로다.
  const other = await agent('다른 AI', t.lead);
  expect(await revokeAgentTokens(migratorDb, t.ai.user.publicId)).toBe(2);
  for (const token of [second.token, third.token]) await expectError(await (await contextWith(bearer(token))).get('/worker/v1/me'), 401, 'unauthenticated');
  expect((await other.worker.get('/worker/v1/me')).status()).toBe(200);
  // 남의 계정 이름으로 내 토큰 번호를 회수할 수 없다.
  const mine = await issueAgentToken(migratorDb, t.ai.user.publicId);
  expect(await revokeAgentTokens(migratorDb, other.user.publicId, mine.tokenId)).toBe(0);
  expect((await (await contextWith(bearer(mine.token))).get('/worker/v1/me')).status()).toBe(200);
});

test('운영자 명령은 토큰을 본인만 읽는 파일에 쓰고 화면에는 내보내지 않으며, 목록과 회수에도 값이 나오지 않는다', async () => {
  const t = await team();
  await owner.query('update mandu.agent_tokens set revoked_at = now() where user_id = $1', [t.ai.user.id]);
  const folder = join(mkdtempSync(join(tmpdir(), 'mandu-token-')), 'config');
  const file = join(folder, 'agent-claude.token');
  const run = async (...args: string[]) => {
    const lines: string[] = [];
    await runTokenCommand(migratorDb, args, (line) => lines.push(line));
    return lines.join('\n');
  };

  // --out을 주면 파일에만 쓴다. 폴더는 본인만 들어가고(0700) 파일은 본인만 읽는다(0600).
  const issued = await run('issue', t.ai.user.publicId, '--out', file, '--note', '개발 서버의 Claude');
  let token = readFileSync(file, 'utf8').trim();
  expect(token).toMatch(/^mandu_agt_[A-Za-z0-9_-]{43}$/);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(issued).not.toContain('mandu_agt_');
  expect(issued).toContain(file);
  expect((await (await contextWith(bearer(token))).get('/worker/v1/me')).status()).toBe(200);

  // --replace는 새 토큰을 같은 파일에 쓴 뒤 전에 쓰던 토큰을 회수한다. 샌 토큰이 다시 발급한 뒤에도 살아 있지 않게 한다.
  const first = token;
  const replaced = await run('issue', t.ai.user.publicId, '--out', file, '--replace', '--note', '개발 서버의 Claude');
  token = readFileSync(file, 'utf8').trim();
  expect(token).not.toBe(first);
  expect(replaced).toContain('회수한 이전 토큰: 1개');
  expect(replaced).not.toContain('mandu_agt_');
  await expectError(await (await contextWith(bearer(first))).get('/worker/v1/me'), 401, 'unauthenticated');
  expect((await (await contextWith(bearer(token))).get('/worker/v1/me')).status()).toBe(200);
  // 화면에만 내보내는 발급과는 함께 쓸 수 없다(새 토큰이 안전하게 쓰인 뒤에만 회수한다).
  await expect(run('issue', t.ai.user.publicId, '--replace')).rejects.toBeInstanceOf(UsageError);

  // --out이 없으면 마지막 줄로 한 번만 출력한다.
  const shown = await run('issue', t.ai.user.publicId);
  const printed = shown.split('\n').filter((line) => line.includes('mandu_agt_'));
  expect(printed).toHaveLength(1);
  expect(printed[0]).toMatch(/^mandu_agt_[A-Za-z0-9_-]{43}$/);
  expect(shown.split('\n').at(-1)).toBe(printed[0]);

  // 목록에는 번호, 상태, 메모만 나온다.
  const listed = await run('list', t.ai.user.publicId);
  expect(listed).toContain('개발 서버의 Claude');
  expect(listed).toContain('사용 중');
  expect(listed).not.toContain('mandu_agt_');
  expect(listed).not.toContain(createHash('sha256').update(token).digest('hex'));

  // 이미 둘이면 발급을 거절하고 파일을 건드리지 않는다. 오류 글에도 토큰이 없다.
  const refused = await run('issue', t.ai.user.publicId, '--out', file).catch((error: Error) => error);
  expect(refused).toBeInstanceOf(Error);
  expect((refused as Error).message).toMatch(/two live tokens/);
  expect((refused as Error).message).not.toContain('mandu_agt_');
  expect(readFileSync(file, 'utf8').trim()).toBe(token);

  // 사용법이 틀리면 아무것도 하지 않는다: 상대 경로, 모르는 옵션, 값이 빠진 옵션, 사람 계정.
  for (const args of [['issue', t.ai.user.publicId, '--out', 'agent.token'], ['issue', t.ai.user.publicId, '--print'], ['issue', t.ai.user.publicId, '--out'], ['issue'], ['reissue', t.ai.user.publicId], []]) {
    await expect(run(...args)).rejects.toBeInstanceOf(UsageError);
  }
  await expect(run('issue', t.carol.user.publicId, '--out', join(folder, 'human.token'))).rejects.toThrow(/No such AI teammate account/);
  expect(() => statSync(join(folder, 'human.token'))).toThrow();

  // 회수하면 다음 요청부터 거절된다.
  expect(await run('revoke', t.ai.user.publicId)).toContain('2개');
  await expectError(await (await contextWith(bearer(token))).get('/worker/v1/me'), 401, 'unauthenticated');
  expect(await run('list', t.ai.user.publicId)).not.toContain('사용 중');
});

test('책임지는 사람을 다른 사람으로 바꾸면 그 AI 팀원의 토큰과 세션이 모두 끝나고, 같은 사람으로 다시 정하면 그대로다', async () => {
  const t = await team();
  // 같은 사람으로 다시 정하는 것은 아무것도 끝내지 않는다.
  await setAgentManager(migratorDb, t.ai.user.publicId, t.lead.user.publicId);
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
  expect((await t.ai.browser.get('/api/v1/me')).status()).toBe(200);

  // 다른 사람으로 바꾸면 전 책임자의 환경에 남은 토큰과 세션으로는 더 쓰거나 읽을 수 없다.
  await setAgentManager(migratorDb, t.ai.user.publicId, t.carol.user.publicId);
  await expectError(await t.ai.worker.get('/worker/v1/me'), 401, 'unauthenticated');
  await expectError(await t.ai.browser.get('/api/v1/me'), 401, 'unauthenticated');
  expect((await tokenRow(t.ai.token)).revoked_at).not.toBeNull();

  // 새 책임자가 다시 발급하면 된다.
  const again = await issueAgentToken(migratorDb, t.ai.user.publicId, '새 책임자의 환경');
  const me = await (await contextWith(bearer(again.token))).get('/worker/v1/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).account.managedBy).toEqual({ displayName: t.carol.user.displayName });
});

test('마지막으로 쓴 때는 요청마다 고치지 않고 한 시간에 한 번만 고친다', async () => {
  const t = await team();
  const before = await tokenRow(t.ai.token);
  for (let count = 0; count < 3; count += 1) expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
  expect((await tokenRow(t.ai.token)).last_used_at).toEqual(before.last_used_at);

  // 한 시간이 지난 값이면 다음 요청이 고친다. 그 뒤의 요청은 다시 고치지 않는다.
  await owner.query("update mandu.agent_tokens set last_used_at = now() - interval '2 hours' where id = $1", [before.id]);
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
  const touched = (await tokenRow(t.ai.token)).last_used_at;
  expect(Date.now() - touched.getTime()).toBeLessThan(60_000);
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
  expect((await tokenRow(t.ai.token)).last_used_at).toEqual(touched);
  // 거절된 토큰의 요청은 아무것도 고치지 않는다.
  await owner.query("update mandu.agent_tokens set last_used_at = now() - interval '15 days' where id = $1", [before.id]);
  const stale = (await tokenRow(t.ai.token)).last_used_at;
  await expectError(await t.ai.worker.get('/worker/v1/me'), 401, 'unauthenticated');
  expect((await tokenRow(t.ai.token)).last_used_at).toEqual(stale);
});

test('토큰으로 업무를 등록하고 시작하고 결과를 적고 그림을 붙여 리뷰로 넘기며, 같은 요청을 다시 보내도 한 번만 반영된다', async () => {
  const t = await team();

  // 내 계정과 책임지는 사람, 내 프로젝트.
  expect((await (await t.ai.worker.get('/worker/v1/me')).json()).account).toEqual({
    id: t.ai.user.publicId,
    displayName: t.ai.user.displayName,
    kind: 'agent',
    managedBy: { displayName: t.lead.user.displayName },
  });
  const projects = (await (await t.ai.worker.get('/worker/v1/projects')).json()).projects as Array<Record<string, unknown>>;
  expect(projects).toEqual([{ id: t.project.publicId, name: t.project.name, timeZone: 'Asia/Seoul', role: 'member', state: 'active', version: 1 }]);

  // 등록: 같은 요청 번호로 다시 보내면 업무는 하나만 생기고 같은 답이 온다. 번호는 같은데 내용이 다르면 충돌이다.
  const operationId = randomUUID();
  const params = { title: '토큰으로 등록한 업무', goal: '목표', criteria: '완료 조건', ownerId: t.ai.user.publicId };
  const first = await write(t.ai.worker, `/worker/v1/projects/${t.project.publicId}/tasks`, params, { operationId });
  const again = await write(t.ai.worker, `/worker/v1/projects/${t.project.publicId}/tasks`, params, { operationId });
  let task = await taskOf(first, 201);
  expect((await taskOf(again, 201)).id).toBe(task.id);
  await expectError(await write(t.ai.worker, `/worker/v1/projects/${t.project.publicId}/tasks`, { ...params, title: '다른 내용' }, { operationId }), 409, 'operation_conflict');
  expect((await owner.query('select 1 from mandu.tasks where project_id = $1', [t.project.id])).rowCount).toBe(1);
  expect([task.status, task.owner?.kind, task.canEdit]).toEqual(['todo', 'agent', true]);

  // 시작과 작업 결과. 예전 버전으로 보내면 충돌이고 저장되지 않는다.
  const stale = task;
  task = await taskOf(await patchByAgent(t.ai, task, { status: 'active' }));
  expect(task.status).toBe('active');
  await expectError(await patchByAgent(t.ai, stale, { result: '예전 버전으로 적은 결과' }), 409, 'version_conflict');
  const resultOperation = randomUUID();
  const written = await patchByAgent(t.ai, task, { result: '바뀐 곳: /projects. 실제 데이터로 확인함' }, resultOperation);
  const resent = await patchByAgent(t.ai, task, { result: '바뀐 곳: /projects. 실제 데이터로 확인함' }, resultOperation);
  task = await taskOf(written);
  expect((await taskOf(resent)).version).toBe(task.version);
  expect(task.result).toBe('바뀐 곳: /projects. 실제 데이터로 확인함');
  expect(task.history.filter((item) => 'result' in item.changes)).toHaveLength(1);

  // 그림 붙이기. 브라우저의 올리기 경로와 같은 검사다: 형식을 속인 내용, 그림이 아닌 형식, 5MB를 넘는 내용은 받지 않는다.
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  expect(await reasonOf(await upload(t.ai.worker, '/worker/v1', task, html, 'image/png'))).toBe('file.type_not_allowed');
  expect(await reasonOf(await upload(t.ai.worker, '/worker/v1', task, PNG, 'image/jpeg'))).toBe('file.type_not_allowed');
  expect((await upload(t.ai.worker, '/worker/v1', task, html, 'text/html')).status()).toBe(415);
  const tooBig = await upload(t.ai.worker, '/worker/v1', task, Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])).then((response) => response.status(), () => 413);
  expect(tooBig).toBe(413);
  task = await taskOf(await upload(t.ai.worker, '/worker/v1', task), 201);
  expect(task.files).toEqual([expect.objectContaining({ name: '화면.png', uploadedByKind: 'agent' })]);
  // 구성원인 사람이 그 그림을 볼 수 있다.
  expect(Buffer.compare(await (await t.carol.context.get(`/api/v1/files/${task.files[0]!.id}`)).body(), PNG)).toBe(0);

  // 다음 단계로 넘기다 판단 단계에 닿으면 리뷰 요청이다. 자기 업무의 리뷰는 스스로 통과시킬 수 없다.
  task = await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`));
  while (!atGate(task)) task = await taskOf(await patchByAgent(t.ai, task, { step: 'next' }));
  expect([task.status, task.canAdvance]).toEqual(['review', false]);
  expect(await reasonOf(await patchByAgent(t.ai, task, { step: 'next' }))).toBe('task.gate_by_other');
  // 사람의 결정함에 AI가 넘긴 리뷰로 나오고, AI의 "내가 기다리는 것"에 넘긴 업무로 나온다.
  const inbox = (await (await t.carol.context.get('/api/v1/decisions')).json()).decisions as { review: { items: Array<{ id: string; by: { kind: string } }> } };
  expect(inbox.review.items).toEqual([expect.objectContaining({ id: task.id, by: expect.objectContaining({ kind: 'agent' }) })]);
  let waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting as Record<string, { total: number; items: Array<Record<string, unknown>> }>;
  expect(waiting.submitted!.items).toEqual([expect.objectContaining({ task: { id: task.id, title: '토큰으로 등록한 업무' }, onHold: false })]);
  expect([waiting.review!.total, waiting.request!.total, waiting.sent!.total, waiting.reviewed!.total]).toEqual([0, 0, 0, 0]);

  // 사람이 되돌리면 "내가 기다리는 것"에 되돌린 사람과 함께 나온다.
  await taskOf(await patchByHuman(t.carol, task, { step: 'back' }));
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect(waiting.submitted!.total).toBe(0);
  expect(waiting.reviewed!.items).toEqual([
    expect.objectContaining({ task: { id: task.id, title: '토큰으로 등록한 업무' }, outcome: 'returned', by: { id: t.carol.user.publicId, displayName: t.carol.user.displayName, kind: 'human' } }),
  ]);
  // 이력에는 AI가 한 일이 AI의 것으로 남는다.
  const seen = await taskOf(await t.carol.context.get(`/api/v1/tasks/${task.id}`));
  expect(seen.history.filter((item) => item.byKind === 'agent').length).toBeGreaterThanOrEqual(4);

  // 다시 넘긴 리뷰를 사람이 통과시켜 완료되면, 단계의 자리가 그대로여도 통과로 나온다(마지막 판단 단계).
  task = await taskOf(await patchByAgent(t.ai, seen, { step: 'next' }));
  expect(atGate(task)).toBe(true);
  expect((await taskOf(await patchByHuman(t.carol, task, { step: 'next' }))).status).toBe('done');
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect(waiting.reviewed!.total).toBe(2);
  expect(waiting.reviewed!.items[0]).toEqual(
    expect.objectContaining({ outcome: 'passed', step: expect.objectContaining({ key: task.steps[task.stepPosition! - 1]!.key }), by: expect.objectContaining({ id: t.carol.user.publicId }) }),
  );

  // 내가 만들지도 맡지도 않은 업무의 마지막 판단 통과는 나오지 않는다.
  const others = await toGateByHuman(t.carol, await createByHuman(t.carol, t.project, { title: '캐럴의 업무', ownerId: t.carol.user.publicId }));
  expect((await taskOf(await patchByHuman(t.lead, others, { step: 'next' }))).status).toBe('done');
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect(waiting.reviewed!.total).toBe(2);
  expect(JSON.stringify(waiting.reviewed)).not.toContain(others.id);
  // 같은 프로젝트의 다른 AI 팀원에게도 내 업무의 통과가 나오지 않는다.
  const other = await agent('다른 AI', t.lead);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, other.user.id]);
  const theirs = (await (await other.worker.get('/worker/v1/waiting')).json()).waiting as typeof waiting;
  expect(theirs.reviewed!.total).toBe(0);
  // 구성원에서 제외되면 그 프로젝트의 것은 나오지 않는다(요청 자체가 거절되지 않고 빈 목록이다).
  await removeMember(owner, t.project.id, t.ai.user.id);
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect([waiting.reviewed!.total, waiting.submitted!.total, waiting.answered!.total]).toEqual([0, 0, 0]);
});

test('토큰으로 남의 업무에 수정을 요청하고 거두며, 남의 일반 리뷰를 통과시키고, 자기 업무에 온 요청을 승인한다. 반려와 사람의 결정은 워커 주소에 없다', async () => {
  const t = await team();
  const theirs = await createByHuman(t.carol, t.project, { title: '캐럴의 업무', ownerId: t.carol.user.publicId });

  // 남의 업무는 직접 고칠 수 없고 수정 요청을 올린다. 올린 요청은 스스로 거둘 수 있다.
  await expectError(await patchByAgent(t.ai, theirs, { title: 'AI가 고친 제목' }), 403, 'forbidden');
  let seen = await taskOf(await write(t.ai.worker, `/worker/v1/tasks/${theirs.id}/change-requests`, { changes: { priority: 'urgent' }, note: '급합니다' }), 201);
  const mine = seen.changeRequests[0]!;
  expect([mine.state, mine.canCancel, mine.canDecide]).toEqual(['open', true, false]);
  let waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting as Record<string, { total: number; items: Array<Record<string, unknown>> }>;
  expect(waiting.sent!.items.map((item) => item.id)).toEqual([mine.id]);
  // 자기가 올린 요청은 스스로 승인할 수 없다.
  await expectError(await write(t.ai.worker, `/worker/v1/change-requests/${mine.id}/approve`), 403, 'forbidden');
  seen = await taskOf(await write(t.ai.worker, `/worker/v1/change-requests/${mine.id}/cancel`));
  expect(seen.changeRequests[0]!.state).toBe('canceled');
  // 다시 올린 요청을 사람이 반려하면 남긴 글과 함께 답으로 돌아온다.
  seen = await taskOf(await write(t.ai.worker, `/worker/v1/tasks/${theirs.id}/change-requests`, { changes: { priority: 'low' } }), 201);
  const second = seen.changeRequests.find((item) => item.state === 'open')!;
  await taskOf(await write(t.carol.context, `/api/v1/change-requests/${second.id}/reject`, { note: '지금 우선순위가 맞습니다' }));
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect(waiting.sent!.total).toBe(0);
  expect(waiting.answered!.items).toEqual([
    expect.objectContaining({ id: second.id, state: 'rejected', note: '지금 우선순위가 맞습니다', by: { id: t.carol.user.publicId, displayName: t.carol.user.displayName, kind: 'human' } }),
  ]);

  // 남의 일반 업무의 리뷰: 통과시킬 수 있고 AI가 한 것으로 남는다.
  const review = await toGateByHuman(t.carol, theirs);
  waiting = (await (await t.ai.worker.get('/worker/v1/waiting')).json()).waiting;
  expect(waiting.review!.items.map((item) => item.id)).toEqual([review.id]);
  const passed = await taskOf(await patchByAgent(t.ai, await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${review.id}`)), { step: 'next' }));
  expect([passed.status, passed.history[0]!.byKind]).toEqual(['done', 'agent']);

  // 리뷰 필수 업무의 코드 리뷰는 남의 것이어도 통과시킬 수 없다.
  const strict = await toGateByHuman(t.carol, await createByHuman(t.carol, t.project, { title: '리뷰 필수 업무', ownerId: t.carol.user.publicId, reviewRequired: true }));
  for (const step of ['next', 'back']) expect(await reasonOf(await patchByAgent(t.ai, strict, { step }))).toBe('task.gate_by_person');
  expect((await taskOf(await t.carol.context.get(`/api/v1/tasks/${strict.id}`))).version).toBe(strict.version);

  // 자기 업무에 온 요청: 승인은 되고 AI가 승인한 것으로 남는다.
  const own = await createByAgent(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });
  const asked = await taskOf(await write(t.carol.context, `/api/v1/tasks/${own.id}/change-requests`, { changes: { title: 'AI의 업무를 요청대로 고침' }, note: '제목을 고쳐 주세요' }), 201);
  const toOwn = asked.changeRequests[0]!;
  const approved = await taskOf(await write(t.ai.worker, `/worker/v1/change-requests/${toOwn.id}/approve`, { note: '반영했습니다' }));
  expect(approved.title).toBe('AI의 업무를 요청대로 고침');
  expect(approved.changeRequests.find((item) => item.id === toOwn.id)).toMatchObject({ state: 'approved', decidedByKind: 'agent' });
  expect(approved.history[0]).toMatchObject({ byKind: 'agent', requestedByKind: 'human' });

  // 워커 주소에 없는 것: 반려, 삭제, 보류, 취소, 다시 열기, 그림 떼기와 내려받기, 선행 업무, 초대, 구성원, 나가기, 보관, 프로젝트 만들기, 결정함의 다른 주소.
  const another = await taskOf(await write(t.carol.context, `/api/v1/tasks/${own.id}/change-requests`, { changes: { priority: 'high' } }), 201);
  const open = another.changeRequests.find((item) => item.state === 'open')!;
  const project = t.project.publicId;
  const missing: Array<[string, string]> = [
    ['POST', `/worker/v1/change-requests/${open.id}/reject`],
    ['POST', `/worker/v1/tasks/${own.id}/delete`],
    ['POST', `/worker/v1/tasks/${own.id}/hold`],
    ['POST', `/worker/v1/tasks/${own.id}/unhold`],
    ['POST', `/worker/v1/tasks/${own.id}/cancel`],
    ['POST', `/worker/v1/tasks/${own.id}/reopen`],
    ['POST', `/worker/v1/tasks/${own.id}/predecessors`],
    ['POST', `/worker/v1/files/${randomUUID()}/remove`],
    ['GET', `/worker/v1/files/${randomUUID()}`],
    ['POST', '/worker/v1/projects'],
    ['GET', `/worker/v1/projects/${project}`],
    ['POST', `/worker/v1/projects/${project}/invitations`],
    ['GET', '/worker/v1/invitations'],
    ['POST', `/worker/v1/invitations/${randomUUID()}/accept`],
    ['POST', `/worker/v1/projects/${project}/leave`],
    ['POST', `/worker/v1/projects/${project}/archive`],
    ['POST', `/worker/v1/projects/${project}/members/${t.carol.user.publicId}/role`],
    ['POST', `/worker/v1/projects/${project}/members/${t.carol.user.publicId}/remove`],
    ['GET', '/worker/v1/decisions'],
    ['POST', '/worker/v1/auth/logout'],
    ['GET', '/worker/v2/me'],
    ['GET', '/worker/me'],
  ];
  for (const [method, path] of missing) {
    const response = await t.ai.worker.fetch(path, { method, ...(method === 'GET' ? {} : { data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: {} } }) });
    // 없는 경로다. 화면 파일을 대신 주지도 않는다. 출처 확인에서 먼저 걸리는 쓰기 요청은 403이다.
    expect([403, 404], `${method} ${path}`).toContain(response.status());
    expect(response.headers()['content-type'], path).toContain('application/json');
  }
  expect((await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${own.id}`))).changeRequests.find((item) => item.id === open.id)!.state).toBe('open');
  // 받지 않는 칸: 칸반의 순서, 리뷰 필수 여부, 정의하지 않은 칸.
  const current = await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${own.id}`));
  for (const params of [{ before: null }, { reviewRequired: true }, { docsRequired: true }, { status: 'done' }, { step: 'skip' }, { title: '제목', extra: 1 }, {}]) {
    await expectError(await patchByAgent(t.ai, current, params), 400, 'invalid_request');
  }
  expect((await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${own.id}`))).version).toBe(current.version);
});

test('업무 목록은 내가 맡은 것만 보기가 기본이고 쪽으로 나눠 주며, 맥락의 이력은 최근 것만 싣는다', async () => {
  const t = await team();
  const mine: Task[] = [];
  for (const title of ['가 로그인 화면', '나 로그인 오류', '다 결제 화면']) mine.push(await createByAgent(t.ai, t.project, { title, ownerId: t.ai.user.publicId }));
  const theirs = await createByHuman(t.carol, t.project, { title: '라 로그인 100% 점검', ownerId: t.carol.user.publicId });
  await taskOf(await patchByAgent(t.ai, mine[2]!, { status: 'active' }));
  const base = `/worker/v1/projects/${t.project.publicId}/tasks`;
  const page = async (params: Record<string, string> = {}) => {
    const response = await t.ai.worker.get(base, { params });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()) as { tasks: Task[]; total: number; limit: number; offset: number; hasMore: boolean; nextOffset: number | null };
  };

  // 기본: 내가 맡은 것만, 30건까지.
  const all = await page();
  expect(all.tasks.map((task) => task.title)).toEqual(['가 로그인 화면', '나 로그인 오류', '다 결제 화면']);
  expect([all.total, all.limit, all.offset, all.hasMore, all.nextOffset]).toEqual([3, 30, 0, false, null]);
  // 쪽 나누기.
  const firstPage = await page({ limit: '2' });
  expect([firstPage.tasks.length, firstPage.total, firstPage.hasMore, firstPage.nextOffset]).toEqual([2, 3, true, 2]);
  const secondPage = await page({ limit: '2', offset: '2' });
  expect([secondPage.tasks.map((task) => task.title), secondPage.hasMore, secondPage.nextOffset]).toEqual([['다 결제 화면'], false, null]);
  expect((await page({ offset: '10' })).tasks).toEqual([]);
  // 전체, 상태, 제목으로 좁히기. 제목의 %와 _는 글자 그대로 찾는다.
  expect((await page({ scope: 'all' })).tasks.map((task) => task.title)).toContain(theirs.title);
  expect((await page({ status: 'active' })).tasks.map((task) => task.title)).toEqual(['다 결제 화면']);
  expect((await page({ query: '로그인' })).total).toBe(2);
  expect((await page({ scope: 'all', query: '100%' })).tasks.map((task) => task.title)).toEqual([theirs.title]);
  expect((await page({ scope: 'all', query: '%' })).total).toBe(1);
  expect((await page({ scope: 'all', query: '_' })).total).toBe(0);
  // 형식이 다른 값은 요청 오류다.
  for (const params of [{ limit: '51' }, { limit: '0x10' }, { limit: '-1' }, { offset: '1e3' }, { scope: 'everyone' }, { status: 'deleted' }, { query: '' }, { other: '1' }]) {
    await expectError(await t.ai.worker.get(base, { params }), 400, 'invalid_request');
  }

  // 맥락: 이력은 기본 10건, 요청하면 100건까지.
  let task = mine[0]!;
  for (let count = 1; count <= 12; count += 1) task = await taskOf(await patchByAgent(t.ai, task, { goal: `목표 ${count}` }));
  expect(task.history).toHaveLength(10);
  expect((await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`))).history).toHaveLength(10);
  expect((await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`, { params: { history: '100' } }))).history).toHaveLength(13);
  expect((await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`, { params: { history: '0' } }))).history).toHaveLength(0);
  await expectError(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`, { params: { history: '101' } }), 400, 'invalid_request');
  // 응답에 내부 번호, 저장소의 열쇠, 이메일, 토큰이 없다.
  const raw = await (await t.ai.worker.get(`/worker/v1/tasks/${task.id}`, { params: { history: '100' } })).text();
  expect(raw).not.toMatch(/storageKey|storage_key|email|user_id|token|"managed_by"/);
});

test('토큰으로는 구성원이 아닌 프로젝트의 업무와 맥락을 읽거나 바꿀 수 없고, 없는 것과 같은 답을 받는다', async () => {
  const t = await team('토큰 시험 A');
  // 같은 상태의 자료를 둔 다른 프로젝트. AI 팀원은 구성원이 아니다.
  const outsider = await human('다른 프로젝트의 소유자');
  const other = await addProject(owner, `토큰 시험 B ${randomUUID().slice(0, 8)}`, outsider.user.id);
  const mine = await createByAgent(t.ai, t.project, { title: 'A의 업무', ownerId: t.ai.user.publicId });
  const hidden = await createByHuman(outsider, other, { title: 'B의 업무', goal: 'B의 비밀 목표', ownerId: outsider.user.publicId });
  // 다른 프로젝트의 사람은 A의 업무에 요청을 올릴 수 없다(반대 방향도 같은 규칙이다).
  await expectError(await write(outsider.context, `/api/v1/tasks/${mine.id}/change-requests`, { changes: { priority: 'high' } }), 403, 'forbidden');
  const baseline = await taskOf(await upload(outsider.context, '/api/v1', hidden, PNG, 'image/png', { origin: apiUrl }), 201);
  const file = baseline.files[0]!;

  const none = randomUUID();
  const sameAnswer = async (seenResponse: APIResponse, missingResponse: APIResponse) => {
    await expectError(seenResponse, 403, 'forbidden');
    await expectError(missingResponse, 403, 'forbidden');
    expect(await seenResponse.text()).toBe(await missingResponse.text());
  };
  // 읽기: 목록과 맥락.
  await sameAnswer(await t.ai.worker.get(`/worker/v1/projects/${other.publicId}/tasks`, { params: { scope: 'all' } }), await t.ai.worker.get(`/worker/v1/projects/${none}/tasks`));
  await sameAnswer(await t.ai.worker.get(`/worker/v1/projects/${other.publicId}/members`), await t.ai.worker.get(`/worker/v1/projects/${none}/members`));
  await sameAnswer(await t.ai.worker.get(`/worker/v1/tasks/${hidden.id}`), await t.ai.worker.get(`/worker/v1/tasks/${none}`));
  // 쓰기: 등록, 고치기, 시작, 넘기기, 수정 요청, 그림.
  await sameAnswer(
    await write(t.ai.worker, `/worker/v1/projects/${other.publicId}/tasks`, { title: 'B에 끼워 넣은 업무' }),
    await write(t.ai.worker, `/worker/v1/projects/${none}/tasks`, { title: 'B에 끼워 넣은 업무' }),
  );
  for (const params of [{ title: 'AI가 고친 B의 업무' }, { status: 'active' }, { step: 'next' }, { result: 'AI가 적은 결과' }]) {
    await sameAnswer(await patchByAgent(t.ai, hidden, params), await patchByAgent(t.ai, { id: none, version: 1 }, params));
  }
  await sameAnswer(
    await write(t.ai.worker, `/worker/v1/tasks/${hidden.id}/change-requests`, { changes: { priority: 'low' } }),
    await write(t.ai.worker, `/worker/v1/tasks/${none}/change-requests`, { changes: { priority: 'low' } }),
  );
  await sameAnswer(await upload(t.ai.worker, '/worker/v1', hidden), await upload(t.ai.worker, '/worker/v1', { id: none }));
  // A의 업무를 B의 업무 아래에 두거나, B의 사람을 책임자로 둘 수 없다.
  expect((await write(t.ai.worker, `/worker/v1/projects/${t.project.publicId}/tasks`, { title: 'B 아래의 업무', parentId: hidden.id })).ok()).toBe(false);
  expect((await patchByAgent(t.ai, mine, { ownerId: outsider.user.publicId })).ok()).toBe(false);

  // 목록, 내 프로젝트, 내가 기다리는 것 어디에도 B의 것이 없다.
  const texts = await Promise.all(
    ['/worker/v1/projects', `/worker/v1/projects/${t.project.publicId}/tasks?scope=all`, '/worker/v1/waiting', `/worker/v1/tasks/${mine.id}?history=100`].map(async (path) => (await t.ai.worker.get(path)).text()),
  );
  for (const text of texts) {
    expect(text).not.toContain(other.publicId);
    expect(text).not.toContain(hidden.id);
    expect(text).not.toContain('B의');
    expect(text).not.toContain(file.id);
  }
  // 저장된 값이 그대로다.
  const after = await taskOf(await outsider.context.get(`/api/v1/tasks/${hidden.id}`));
  expect([after.version, after.title, after.status, after.files.length, after.changeRequests.length]).toEqual([baseline.version, 'B의 업무', 'todo', 1, 0]);
  expect((await owner.query('select title from mandu.tasks where project_id = $1', [other.id])).rows).toEqual([{ title: 'B의 업무' }]);

  // 구성원에서 제외하면 같은 토큰의 다음 요청부터 A도 보이지 않는다. 토큰과 계정은 그대로 유효하다.
  await owner.query("update mandu.memberships set state = 'removed' where project_id = $1 and user_id = $2", [t.project.id, t.ai.user.id]);
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
  expect((await (await t.ai.worker.get('/worker/v1/projects')).json()).projects).toEqual([]);
  await expectError(await t.ai.worker.get(`/worker/v1/tasks/${mine.id}`), 403, 'forbidden');
  await expectError(await t.ai.worker.get(`/worker/v1/projects/${t.project.publicId}/tasks`), 403, 'forbidden');
  await expectError(await t.ai.worker.get(`/worker/v1/projects/${t.project.publicId}/members`), 403, 'forbidden');
  await expectError(await patchByAgent(t.ai, mine, { title: '제외된 뒤에 고친 제목' }), 403, 'forbidden');
  // 제외되기 전에 처리한 요청의 번호를 다시 보내도 예전 결과를 돌려주지 않는다.
  const op = randomUUID();
  await owner.query("update mandu.memberships set state = 'active' where project_id = $1 and user_id = $2", [t.project.id, t.ai.user.id]);
  const done = await taskOf(await patchByAgent(t.ai, await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${mine.id}`)), { goal: '제외 전에 적은 목표' }, op));
  await owner.query("update mandu.memberships set state = 'removed' where project_id = $1 and user_id = $2", [t.project.id, t.ai.user.id]);
  await expectError(await patchByAgent(t.ai, { id: mine.id, version: done.version - 1 }, { goal: '제외 전에 적은 목표' }, op), 403, 'forbidden');
});

test('AI 팀원의 브라우저 세션으로는 읽기만 되고 쓰기는 고정된 사유로 거절되며, 사람의 세션은 전과 같다', async () => {
  const t = await team();
  const own = await createByAgent(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });
  const theirs = await createByHuman(t.carol, t.project, { title: '캐럴의 업무', ownerId: t.carol.user.publicId });
  const withFile = await taskOf(await upload(t.ai.worker, '/worker/v1', own), 201);
  const asked = await taskOf(await write(t.carol.context, `/api/v1/tasks/${own.id}/change-requests`, { changes: { priority: 'high' } }), 201);
  const request = asked.changeRequests[0]!;
  const before = await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${own.id}`));

  // 읽기: 화면이 부르는 조회가 모두 된다. 붙은 그림도 내려받을 수 있다.
  const { browser } = t.ai;
  for (const path of [
    '/api/v1/me',
    '/api/v1/projects',
    `/api/v1/projects/${t.project.publicId}`,
    `/api/v1/projects/${t.project.publicId}/tasks`,
    `/api/v1/tasks/${own.id}`,
    `/api/v1/tasks/${theirs.id}`,
    '/api/v1/decisions',
    '/api/v1/decisions/count',
    '/api/v1/invitations',
    `/api/v1/files/${withFile.files[0]!.id}`,
  ]) {
    expect((await browser.get(path)).status(), path).toBe(200);
  }

  // 쓰기: 자기 업무에 하는 것도, 허용된 동작도 모두 같은 사유로 거절된다. 그림 올리기도 쓰기다.
  const filesBefore = (await owner.query('select count(*)::int as count from mandu.task_files')).rows[0].count as number;
  const version = before.version;
  const refusals: Array<[string, Promise<APIResponse>]> = [
    ['업무 등록', write(browser, `/api/v1/projects/${t.project.publicId}/tasks`, { title: '세션으로 만든 업무' })],
    ['업무 고치기', browser.patch(`/api/v1/tasks/${own.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: version }, params: { title: '세션으로 고친 제목' } } })],
    ['업무 시작', browser.patch(`/api/v1/tasks/${own.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: version }, params: { status: 'active' } } })],
    ['수정 요청', write(browser, `/api/v1/tasks/${theirs.id}/change-requests`, { changes: { priority: 'low' } })],
    ['요청 승인', write(browser, `/api/v1/change-requests/${request.id}/approve`)],
    ['요청 반려', write(browser, `/api/v1/change-requests/${request.id}/reject`)],
    ['그림 올리기', upload(browser, '/api/v1', own, PNG, 'image/png', { origin: apiUrl })],
    ['그림 떼기', write(browser, `/api/v1/files/${withFile.files[0]!.id}/remove`)],
    ['선행 업무', write(browser, `/api/v1/tasks/${own.id}/predecessors`, { taskId: theirs.id }, { expectedVersion: version })],
    ['삭제', write(browser, `/api/v1/tasks/${own.id}/delete`, {}, { expectedVersion: version })],
    ['보류', write(browser, `/api/v1/tasks/${own.id}/hold`, { reason: '세션으로 보류' }, { expectedVersion: version })],
    ['취소', write(browser, `/api/v1/tasks/${own.id}/cancel`, { reason: '세션으로 취소' }, { expectedVersion: version })],
    ['나가기', write(browser, `/api/v1/projects/${t.project.publicId}/leave`, {}, { expectedVersion: 1 })],
    ['초대', write(browser, `/api/v1/projects/${t.project.publicId}/invitations`, { accountId: t.carol.user.publicId, role: 'member' })],
    ['프로젝트 만들기', write(browser, '/api/v1/projects', { name: '세션으로 만든 프로젝트', timeZone: 'Asia/Seoul' })],
  ];
  for (const [label, pending] of refusals) expect(await reasonOf(await pending), label).toBe('session.read_only');
  const after = await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${own.id}`));
  expect([after.version, after.title, after.status, after.files.length, after.changeRequests[0]!.state]).toEqual([before.version, 'AI의 업무', 'todo', 1, 'open']);
  expect((await owner.query('select count(*)::int as count from mandu.task_files')).rows[0].count).toBe(filesBefore);
  expect((await owner.query('select 1 from mandu.tasks where project_id = $1', [t.project.id])).rowCount).toBe(2);
  // 출처가 다른 쓰기는 전처럼 출처 확인에서 먼저 거절된다.
  await expectError(await browser.post(`/api/v1/projects/${t.project.publicId}/tasks`, { data: {} }), 403, 'forbidden');

  // API의 확인을 지나친 요청도 DB가 거절한다. 앱 계정으로 AI 계정의 범위를 직접 걸어 확인한다.
  const create = (tx: Transaction) => tx.query('select mandu.create_task($1, $2)', [t.project.publicId, JSON.stringify({ title: 'DB로 직접 만든 업무' })]);
  // 브라우저의 길(길을 걸지 않음)에서 쓰기 트랜잭션: 읽는 함수까지 모두 거절한다.
  await expect(withScope(app, { userId: t.ai.user.id, access: 'write' }, create)).rejects.toMatchObject({ code: 'MD400', message: 'session.read_only' });
  await expect(withScope(app, { userId: t.ai.user.id, access: 'write' }, (tx) => tx.query('select mandu.my_decision_count()'))).rejects.toMatchObject({ code: 'MD400', message: 'session.read_only' });
  // 브라우저의 길에서 읽기 전용 트랜잭션: 읽기는 되고 쓰기는 PostgreSQL이 거절한다.
  expect((await withScope(app, { userId: t.ai.user.id }, (tx) => tx.query('select mandu.my_decision_count() as count'))).rows[0]).toEqual({ count: 1 });
  await expect(withScope(app, { userId: t.ai.user.id }, create)).rejects.toMatchObject({ code: '25006' });
  // 길의 값을 엉뚱하게 걸어도 워커 주소로 치지 않는다.
  const client = await app.connect();
  try {
    for (const channel of ['browser', 'WORKER', 'worker ', '']) {
      await client.query('begin');
      await client.query("select set_config('mandu.user_id', $1, true), set_config('mandu.channel', $2, true)", [t.ai.user.id, channel]);
      await expect(client.query('select mandu.create_task($1, $2)', [t.project.publicId, JSON.stringify({ title: 'DB로 직접 만든 업무' })])).rejects.toMatchObject({ message: 'session.read_only' });
      await client.query('rollback');
    }
  } finally {
    client.release();
  }
  expect((await owner.query('select 1 from mandu.tasks where project_id = $1', [t.project.id])).rowCount).toBe(2);
  // 워커 주소의 길에서는 된다(되돌린다).
  await expect(
    withScope(app, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, async (tx) => {
      await create(tx);
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');

  // 앱 계정이 함수 없이 직접 쓰는 요청 번호 기록도 같다: 브라우저의 길에서는 정책이 거절하고 워커 주소의 길에서만 된다.
  const record = (tx: Transaction) =>
    tx.query("insert into mandu.operations (user_id, operation_id, action, request_digest, result) values ($1, $2, 'direct', $3, '{}')", [t.ai.user.id, randomUUID(), Buffer.alloc(32)]);
  await expect(withScope(app, { userId: t.ai.user.id, access: 'write' }, record)).rejects.toMatchObject({ code: '42501' });
  await expect(
    withScope(app, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, async (tx) => {
      await record(tx);
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');

  // 사람의 세션은 전과 같다: 길을 걸지 않은 쓰기 트랜잭션에서 쓰고 읽는다.
  const made = await createByHuman(t.carol, t.project, { title: '사람이 세션으로 만든 업무' });
  expect((await taskOf(await patchByHuman(t.carol, made, { title: '사람이 세션으로 고친 업무' }))).title).toBe('사람이 세션으로 고친 업무');
  expect((await taskOf(await upload(t.carol.context, '/api/v1', made, PNG, 'image/png', { origin: apiUrl }), 201)).files).toHaveLength(1);
  // AI 팀원도 세션을 끝낼 수는 있다(자기 세션을 지우는 것뿐이다).
  expect((await browser.post('/auth/logout', { headers: { origin: apiUrl } })).status()).toBe(200);
  await expectError(await browser.get('/api/v1/me'), 401, 'unauthenticated');
  expect((await t.ai.worker.get('/worker/v1/me')).status()).toBe(200);
});

test('인증하지 않은 요청의 그림은 저장소에 닿지 않는다', async () => {
  const t = await team();
  const task = await createByAgent(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });
  const stored = async () => (await owner.query('select count(*)::int as count from mandu.task_files where task_id = (select id from mandu.tasks where public_id = $1)', [task.id])).rows[0].count as number;
  const bare = await contextWith({});
  await expectError(await upload(bare, '/worker/v1', task), 401, 'unauthenticated');
  await expectError(await upload(await contextWith(bearer(newAgentToken())), '/worker/v1', task), 401, 'unauthenticated');
  // 본문을 읽기 전에 거절하므로 한도를 넘는 본문도 413이 아니라 401이다.
  const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
  expect(await upload(bare, '/worker/v1', task, big).then((response) => response.status(), () => 401)).toBe(401);
  expect(await stored()).toBe(0);
});
