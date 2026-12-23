import { randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, request, test } from '@playwright/test';
import { parseMessage } from '@mandu/contracts';
import { createPool, type Pool } from '@mandu/db';
import { apiUrl, issuerUrl, migratorDb, testUserPassword } from './env.js';
import { addProject, removeMember, type SeededProject } from './fixtures.js';

/* 로그인과 API를 거친 프로젝트 접근.
   시험용 Keycloak의 계정(alice, bob, carol, dave)으로 실제 로그인 절차를 밟는다.
   계정은 여러 시험이 함께 쓰므로, 목록은 "이 시험이 만든 프로젝트가 있는가/없는가"로만 확인한다. */

const SESSION_COOKIE = 'mandu_session';

let owner: Pool;
const contexts: APIRequestContext[] = [];

test.beforeAll(async () => {
  owner = createPool({ ...migratorDb, max: 2 });
});

test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await owner.end();
});

async function newContext(): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL: apiUrl });
  contexts.push(context);
  return context;
}

function loginFormAction(html: string): string {
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (action === undefined) throw new Error('Keycloak 로그인 화면에서 제출 주소를 찾지 못함');
  return action.replaceAll('&amp;', '&');
}

/** 로그인 화면까지 가서 계정 정보를 제출하고, Keycloak이 돌려보내는 콜백 주소를 받는다. 콜백은 아직 부르지 않는다. */
async function authenticate(context: APIRequestContext, username: string, returnTo?: string): Promise<string> {
  const loginPage = await context.get('/auth/login', { params: returnTo === undefined ? {} : { returnTo } });
  expect(loginPage.url()).toContain(`${issuerUrl}/protocol/openid-connect/auth`);
  const submitted = await context.post(loginFormAction(await loginPage.text()), {
    form: { username, password: testUserPassword, credentialId: '' },
    maxRedirects: 0,
  });
  expect(submitted.status(), await submitted.text()).toBe(302);
  const callback = submitted.headers().location!;
  expect(callback).toContain(`${apiUrl}/auth/callback?`);
  return callback;
}

/** 로그인을 끝낸 요청 맥락과 그 계정의 정보를 돌려준다. */
async function login(username: string): Promise<{ context: APIRequestContext; me: { id: string; displayName: string }; userId: string }> {
  const context = await newContext();
  const callback = await authenticate(context, username);
  const landed = await context.get(callback, { maxRedirects: 0 });
  expect(landed.status()).toBe(302);
  expect(landed.headers().location).toBe('/');

  const response = await context.get('/api/v1/me');
  expect(response.status()).toBe(200);
  const me = (await response.json()).user as { id: string; displayName: string };
  const { rows } = await owner.query<{ id: string }>('select id from mandu.users where public_id = $1', [me.id]);
  return { context, me, userId: rows[0]!.id };
}

async function projectIds(context: APIRequestContext): Promise<string[]> {
  const response = await context.get('/api/v1/projects');
  expect(response.status()).toBe(200);
  return ((await response.json()).projects as Array<{ id: string }>).map((project) => project.id);
}

async function expectError(response: { status(): number; json(): Promise<unknown> }, status: number, code: string): Promise<void> {
  expect(response.status()).toBe(status);
  // 오류 본문도 공유 계약의 오류 형식이어야 한다.
  expect(parseMessage(await response.json())).toMatchObject({ kind: 'error', code });
}

async function sessionCookie(context: APIRequestContext) {
  const cookie = (await context.storageState()).cookies.find((item) => item.name === SESSION_COOKIE);
  if (cookie === undefined) throw new Error('세션 쿠키가 없음');
  return cookie;
}

async function seedProject(label: string, ownerId: string, members: Record<string, string> = {}): Promise<SeededProject> {
  return addProject(owner, `${label} ${randomUUID().slice(0, 8)}`, ownerId, members);
}

test('로그인하지 않은 요청은 계정과 프로젝트를 조회할 수 없다', async () => {
  const anonymous = await newContext();
  for (const path of ['/api/v1/me', '/api/v1/projects', `/api/v1/projects/${randomUUID()}`]) {
    const response = await anonymous.get(path);
    await expectError(response, 401, 'unauthenticated');
    expect(response.headers()['cache-control'], path).toBe('no-store');
  }
});

test('임의로 만든 세션 쿠키는 로그인으로 인정하지 않는다', async () => {
  const anonymous = await newContext();
  for (const value of [randomBytes(32).toString('base64url'), 'x', `${'a'.repeat(5000)}`]) {
    const response = await anonymous.get('/api/v1/me', { headers: { cookie: `${SESSION_COOKIE}=${value}` } });
    await expectError(response, 401, 'unauthenticated');
  }
});

test('로그인하면 내 계정이 보이고, 처음 로그인한 계정에는 관리 권한도 생성 권한도 없다', async () => {
  const { context, me } = await login('dave');

  const response = await context.get('/api/v1/me');
  expect(await response.json()).toEqual({
    user: { id: me.id, displayName: '데이브 시험', isInstallAdmin: false, canCreateProjects: false },
  });
  expect(await projectIds(context)).toEqual([]);
});

test('세션 쿠키는 스크립트에서 읽을 수 없고, 값에서 계정을 알아낼 수 없다', async () => {
  const { context, me } = await login('alice');
  const cookie = await sessionCookie(context);

  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe('Lax');
  expect(cookie.path).toBe('/');
  expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43,}$/);
  expect(cookie.value).not.toContain(me.id);

  // DB에는 쿠키 값 자체가 아니라 지문만 남는다.
  const stored = await owner.query('select 1 from mandu.sessions where token_hash = $1', [Buffer.from(cookie.value, 'utf8')]);
  expect(stored.rows).toEqual([]);
});

test('두 사용자는 각자 참여한 프로젝트만 목록에서 본다', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const aliceProject = await seedProject('주문 서비스', alice.userId);
  const bobProject = await seedProject('정산 서비스', bob.userId);

  const seenByAlice = await projectIds(alice.context);
  const seenByBob = await projectIds(bob.context);

  expect(seenByAlice).toContain(aliceProject.publicId);
  expect(seenByAlice).not.toContain(bobProject.publicId);
  expect(seenByBob).toContain(bobProject.publicId);
  expect(seenByBob).not.toContain(aliceProject.publicId);
});

test('참여하지 않은 프로젝트의 상세는 없는 프로젝트와 똑같이 거절된다', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const bobProject = await seedProject('정산 서비스', bob.userId);

  const denied = await alice.context.get(`/api/v1/projects/${bobProject.publicId}`);
  const absent = await alice.context.get(`/api/v1/projects/${randomUUID()}`);

  await expectError(denied, 403, 'forbidden');
  await expectError(absent, 403, 'forbidden');
  expect(await denied.json()).toEqual(await absent.json());
  expect(JSON.stringify(await denied.json())).not.toContain(bobProject.name);

  await expectError(await alice.context.get('/api/v1/projects/not-a-uuid'), 400, 'invalid_request');
});

test('프로젝트 상세에는 구성원과 역할만 보이고 내부 번호와 이메일은 나가지 않는다', async () => {
  const alice = await login('alice');
  const carol = await login('carol');
  const project = await seedProject('주문 서비스', alice.userId, { [carol.userId]: 'member' });

  const response = await carol.context.get(`/api/v1/projects/${project.publicId}`);
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({
    project: {
      id: project.publicId,
      name: project.name,
      timeZone: 'Asia/Seoul',
      role: 'member',
      members: [
        { id: alice.me.id, displayName: '앨리스 시험', role: 'owner' },
        { id: carol.me.id, displayName: '캐럴 시험', role: 'member' },
      ],
    },
  });
});

test('구성원에서 제외하면 로그인한 채로도 다음 요청부터 거절된다', async () => {
  const alice = await login('alice');
  const carol = await login('carol');
  const project = await seedProject('주문 서비스', alice.userId, { [carol.userId]: 'member' });
  expect((await carol.context.get(`/api/v1/projects/${project.publicId}`)).status()).toBe(200);

  await removeMember(owner, project.id, carol.userId);

  await expectError(await carol.context.get(`/api/v1/projects/${project.publicId}`), 403, 'forbidden');
  expect(await projectIds(carol.context)).not.toContain(project.publicId);
  // 로그인 자체는 유효하다. 프로젝트 권한만 사라진다.
  expect((await carol.context.get('/api/v1/me')).status()).toBe(200);
});

test('로그아웃하면 그 세션으로는 더 조회할 수 없다', async () => {
  const { context } = await login('bob');
  const cookie = await sessionCookie(context);

  const response = await context.post('/auth/logout', { headers: { origin: apiUrl } });
  expect(response.status()).toBe(204);

  await expectError(await context.get('/api/v1/me'), 401, 'unauthenticated');
  // 쿠키 값을 따로 보관해 두었다가 다시 보내도 통하지 않는다.
  const replay = await (await newContext()).get('/api/v1/me', { headers: { cookie: `${SESSION_COOKIE}=${cookie.value}` } });
  await expectError(replay, 401, 'unauthenticated');
});

test('다른 사이트에서 보낸 로그아웃 요청은 거절하고 세션을 유지한다', async () => {
  const { context } = await login('bob');

  await expectError(await context.post('/auth/logout', { headers: { origin: 'https://evil.example' } }), 403, 'forbidden');
  await expectError(await context.post('/auth/logout'), 403, 'forbidden');
  await expectError(await context.post('/auth/logout', { headers: { origin: 'null' } }), 403, 'forbidden');

  expect((await context.get('/api/v1/me')).status()).toBe(200);
});

test('만료된 세션은 거절한다', async () => {
  const { context, userId } = await login('carol');
  expect((await context.get('/api/v1/me')).status()).toBe(200);

  // 이 시험의 세션만 만료시킨다. 같은 계정으로 로그인한 다른 시험에 영향을 주지 않는다.
  const before = await owner.query<{ token_hash: Buffer }>('select token_hash from mandu.sessions where user_id = $1 order by created_at desc limit 1', [userId]);
  await owner.query("update mandu.sessions set expires_at = now() - interval '1 second' where token_hash = $1", [before.rows[0]!.token_hash]);

  await expectError(await context.get('/api/v1/me'), 401, 'unauthenticated');
});

test('로그인 응답을 꾸며 내거나 다시 쓰면 거절한다', async () => {
  // 로그인을 시작한 적 없는 브라우저가 콜백을 부른다.
  const stranger = await newContext();
  await expectError(await stranger.get('/auth/callback?code=made-up&state=made-up', { maxRedirects: 0 }), 400, 'invalid_request');

  // 로그인을 시작한 브라우저라도 state가 다르면 거절하고, 그 시도는 버린다.
  const context = await newContext();
  const callback = new URL(await authenticate(context, 'alice'));
  const forged = new URL(callback);
  forged.searchParams.set('state', 'made-up');
  await expectError(await context.get(forged.toString(), { maxRedirects: 0 }), 400, 'invalid_request');
  await expectError(await context.get(callback.toString(), { maxRedirects: 0 }), 400, 'invalid_request');
  await expectError(await context.get('/api/v1/me'), 401, 'unauthenticated');

  // 정상 콜백도 한 번만 쓸 수 있다.
  const again = await newContext();
  const used = await authenticate(again, 'alice');
  expect((await again.get(used, { maxRedirects: 0 })).status()).toBe(302);
  await expectError(await again.get(used, { maxRedirects: 0 }), 400, 'invalid_request');
});

test('한 브라우저의 로그인 응답을 다른 브라우저가 쓸 수 없다', async () => {
  const victim = await newContext();
  const attacker = await newContext();
  await attacker.get('/auth/login', { maxRedirects: 0 });
  const callback = await authenticate(victim, 'bob');

  await expectError(await attacker.get(callback, { maxRedirects: 0 }), 400, 'invalid_request');
  await expectError(await attacker.get('/api/v1/me'), 401, 'unauthenticated');
});

test('로그인 후 돌아갈 곳은 같은 서비스 안의 경로만 허용한다', async () => {
  const cases: Array<[string, string]> = [
    ['/projects/alpha?view=board', '/projects/alpha?view=board'],
    ['https://evil.example/', '/'],
    ['//evil.example/', '/'],
    ['/\\evil.example/', '/'],
    ['/auth/logout', '/auth/logout'],
    ['javascript:alert(1)', '/'],
  ];
  for (const [returnTo, expected] of cases) {
    const context = await newContext();
    const callback = await authenticate(context, 'dave', returnTo);
    const landed = await context.get(callback, { maxRedirects: 0 });
    expect(landed.status(), returnTo).toBe(302);
    expect(landed.headers().location, returnTo).toBe(expected);
  }
});

test('한글 경로로 돌아가도록 로그인해도 끝까지 진행된다', async () => {
  const context = await newContext();
  const callback = await authenticate(context, 'dave', '/wiki/결제 정책');
  const landed = await context.get(callback, { maxRedirects: 0 });
  expect(landed.status()).toBe(302);
  expect(landed.headers().location).toBe('/wiki/%EA%B2%B0%EC%A0%9C%20%EC%A0%95%EC%B1%85');
  expect((await context.get('/api/v1/me')).status()).toBe(200);
});

test('계정을 정지하면 로그인한 세션도 다음 요청부터 거절되고 다시 로그인할 수 없다', async () => {
  // 다른 시험이 쓰지 않는 계정으로 확인한다.
  const erin = await login('erin');
  expect((await erin.context.get('/api/v1/me')).status()).toBe(200);

  await owner.query('update mandu.users set disabled_at = now() where id = $1', [erin.userId]);
  try {
    await expectError(await erin.context.get('/api/v1/me'), 401, 'unauthenticated');

    const again = await newContext();
    const callback = await authenticate(again, 'erin');
    await expectError(await again.get(callback, { maxRedirects: 0 }), 403, 'forbidden');
    await expectError(await again.get('/api/v1/me'), 401, 'unauthenticated');
  } finally {
    await owner.query('update mandu.users set disabled_at = null where id = $1', [erin.userId]);
  }
});

test('서버 상태 확인은 로그인 없이 되고 내부 정보를 싣지 않는다', async () => {
  const response = await (await newContext()).get('/healthz');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
