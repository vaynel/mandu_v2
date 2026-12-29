import { randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import type { Pool } from '@mandu/db';
import { apiUrl, issuerUrl } from './env.js';
import { addProject, removeMember, type SeededProject } from './fixtures.js';
import { createHarness, expectError, type Harness, projectIds } from './http.js';

/* 로그인과 API를 거친 프로젝트 접근.
   시험용 Keycloak의 계정(alice, bob, carol, dave)으로 실제 로그인 절차를 밟는다.
   계정은 여러 시험이 함께 쓰므로, 목록은 "이 시험이 만든 프로젝트가 있는가/없는가"로만 확인한다. */

const SESSION_COOKIE = 'mandu_session';

let harness: Harness;
let owner: Pool;

test.beforeAll(() => {
  harness = createHarness();
  owner = harness.owner;
});

test.afterAll(async () => {
  await harness.dispose();
});

const newContext = () => harness.newContext();
const authenticate = (context: APIRequestContext, username: string, returnTo?: string) => harness.authenticate(context, username, returnTo);
const login = (username: string) => harness.login(username);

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
  // 다른 시험이 권한을 주거나 초대하지 않는 계정으로 확인한다.
  const { context, me } = await login('frank');

  const response = await context.get('/api/v1/me');
  expect(await response.json()).toEqual({
    user: { id: me.id, displayName: '프랭크 시험', kind: 'human', isInstallAdmin: false, canCreateProjects: false },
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
      state: 'active',
      version: 1,
      // 스스로 나갈 수 있는지. 팀원은 나갈 수 있다.
      canLeave: true,
      // 시험 서버에서만 연 모의 실행 경로의 지원 여부. 한도와 허용 이력은 포함하지 않는다.
      mockRuns: true,
      members: [
        { id: alice.me.id, displayName: '앨리스 시험', role: 'owner', kind: 'human', managedBy: null },
        { id: carol.me.id, displayName: '캐럴 시험', role: 'member', kind: 'human', managedBy: null },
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
  expect(response.status()).toBe(200);
  // 로그인 서버의 세션도 끝낼 수 있게 그 주소를 알려 준다. 끝나면 Mandu 첫 화면으로 돌아온다.
  const redirectTo = new URL((await response.json()).redirectTo);
  expect(`${redirectTo.origin}${redirectTo.pathname}`).toBe(`${issuerUrl}/protocol/openid-connect/logout`);
  expect(redirectTo.searchParams.get('post_logout_redirect_uri')).toBe(`${apiUrl}/`);
  expect(redirectTo.searchParams.get('client_id')).toBe('mandu-web');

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

  // 정상 콜백도 한 번만 쓸 수 있다. 로그인을 마친 브라우저가 같은 주소를 다시 열면 새 세션 없이 첫 화면으로 간다.
  const again = await newContext();
  const used = await authenticate(again, 'alice');
  expect((await again.get(used, { maxRedirects: 0 })).status()).toBe(302);
  const before = (await again.storageState()).cookies.find((cookie) => cookie.name === SESSION_COOKIE)!.value;
  const replay = await again.get(used, { maxRedirects: 0 });
  expect(replay.status()).toBe(302);
  expect(replay.headers().location).toBe('/');
  expect((await again.storageState()).cookies.find((cookie) => cookie.name === SESSION_COOKIE)!.value).toBe(before);

  // 같은 주소를 가로챈 다른 브라우저는 여전히 거절된다.
  await expectError(await (await newContext()).get(used, { maxRedirects: 0 }), 400, 'invalid_request');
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

test('API 문서는 로그인한 사람에게만 보이고, 모든 API가 묶음별로 들어 있다', async () => {
  // 로그인하지 않으면 화면도 문서 파일도 내려오지 않는다.
  const anonymous = await newContext();
  for (const path of ['/api/docs', '/api/docs/', '/api/docs/json', '/api/docs/yaml']) {
    expect((await anonymous.get(path, { maxRedirects: 0 })).status(), path).toBe(401);
  }

  const alice = await login('alice');
  const page = await alice.context.get('/api/docs/');
  expect(page.status()).toBe(200);
  expect(page.headers()['content-type']).toContain('text/html');
  // 문서 화면에서만 스타일 제한을 풀고, 스크립트는 여전히 같은 출처의 것만 허용한다.
  expect(page.headers()['content-security-policy']).toContain("style-src 'self' 'unsafe-inline'");
  expect(page.headers()['content-security-policy']).not.toContain('script-src');
  expect((await alice.context.get('/api/v1/me')).headers()['content-security-policy']).not.toContain('unsafe-inline');

  const response = await alice.context.get('/api/docs/json');
  expect(response.status()).toBe(200);
  const spec = (await response.json()) as { openapi: string; paths: Record<string, Record<string, { tags?: string[] }>> };
  expect(spec.openapi).toMatch(/^3\./);
  const tagOf = (path: string, method: string) => spec.paths[path]?.[method]?.tags;
  expect(tagOf('/api/v1/projects', 'get')).toEqual(['프로젝트']);
  expect(tagOf('/api/v1/projects/{project}/tasks', 'post')).toEqual(['업무']);
  expect(tagOf('/api/v1/tasks/{task}', 'patch')).toEqual(['업무']);
  expect(tagOf('/api/v1/change-requests/{request}/approve', 'post')).toEqual(['업무']);
  expect(tagOf('/api/v1/projects/{project}/invitations', 'post')).toEqual(['초대']);
  expect(tagOf('/api/v1/invitations/{invitation}/accept', 'post')).toEqual(['초대']);
  // 문서 자체의 경로는 문서에 넣지 않는다.
  expect(Object.keys(spec.paths).filter((path) => path.startsWith('/api/docs'))).toEqual([]);
});
