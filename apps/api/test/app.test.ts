import { parseMessage } from '@mandu/contracts';
import type { Pool } from '@mandu/db';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { loadConfig } from '../src/config.js';
import { dbError, fakePool, SESSION_COOKIE, USER_PUBLIC_ID } from './fake-pool.js';

/* DB와 로그인 서버 없이 확인할 수 있는 공통 처리: 오류 형식, 요청 출처 확인, 응답 헤더. */

const env = {
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: 'secret-value',
  MANDU_SESSION_SECRET: 'session-secret-value-of-32-chars!',
  MANDU_LOG_LEVEL: 'silent',
};
const config = loadConfig(env);

// 이 시험의 경로들은 DB를 쓰지 않는다. 쓰면 바로 실패하게 한다.
const pool = new Proxy({}, { get: () => () => Promise.reject(new Error('db password=hunter2 unreachable')) }) as unknown as Pool;
const brokenOidc: Oidc = {
  start: () => Promise.reject(new Error('issuer secret=hunter2 unreachable')),
  refresh: () => Promise.reject(new Error('unused')),
  finish: () => Promise.reject(new Error('unused')),
  logoutUrl: () => 'https://login.example/realms/mandu/protocol/openid-connect/logout?client_id=mandu-web',
};

const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
async function app(overrides: Record<string, string> = {}) {
  const instance = await buildApp({ config: loadConfig({ ...env, ...overrides }), pool, oidc: brokenOidc });
  apps.push(instance);
  return instance;
}
afterEach(async () => {
  await Promise.all(apps.splice(0).map((instance) => instance.close()));
});

describe('공통 응답', () => {
  it('없는 경로는 계약의 오류 형식으로 404를 돌려준다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/api/v1/nothing' });
    expect(response.statusCode).toBe(404);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
  });

  it('모든 응답에 저장 금지와 형식 추측 금지 헤더를 붙인다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/healthz' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
  });

  it('공개 주소가 https이면 https로만 접속하라는 헤더를 오류 응답을 포함한 모든 응답에 붙인다', async () => {
    const instance = await app();
    for (const [method, url] of [['GET', '/healthz'], ['GET', '/api/v1/me'], ['GET', '/api/v1/nothing'], ['POST', '/auth/logout']] as const) {
      const response = await instance.inject({ method, url });
      // 다른 하위 도메인에는 다른 서비스가 있다. 하위 도메인과 브라우저 내장 목록(preload)에는 걸지 않는다.
      expect(response.headers['strict-transport-security'], url).toBe('max-age=31536000');
    }
  });

  it('공개 주소가 http이면(개발과 시험) https로만 접속하라는 헤더를 붙이지 않는다', async () => {
    const instance = await app({ MANDU_PUBLIC_URL: 'http://127.0.0.1:3000', MANDU_OIDC_ISSUER: 'http://127.0.0.1:8080/realms/mandu', MANDU_ALLOW_INSECURE_HTTP: '1' });
    const response = await instance.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it('내부 오류의 내용은 응답에 싣지 않는다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/auth/login' });
    expect(response.statusCode).toBe(500);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'unavailable' });
    expect(response.body).not.toContain('hunter2');
    expect(response.body).not.toContain('issuer');
  });

  it('DB 오류의 내용도 응답에 싣지 않는다', async () => {
    const cookie = `__Host-mandu_session=${'a'.repeat(43)}`;
    const response = await (await app()).inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('hunter2');
  });

  it('세션 쿠키가 없으면 DB를 조회하지 않고 401로 거절한다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/api/v1/me' });
    expect(response.statusCode).toBe(401);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'unauthenticated' });
  });
});

describe('요청 기록', () => {
  type Line = Record<string, unknown>;
  const TASK_URL = '/api/v1/tasks/22222222-2222-4222-8222-222222222222';

  /** 기록을 켜고 띄운 앱과, 거기에 쌓이는 기록. */
  async function logged(overrides: Record<string, string> = {}, db: Pool = pool) {
    const lines: Line[] = [];
    const raw: string[] = [];
    const instance = await buildApp({
      config: loadConfig({ ...env, MANDU_LOG_LEVEL: 'info', ...overrides }),
      pool: db,
      oidc: brokenOidc,
      logStream: {
        write: (line) => {
          raw.push(line);
          lines.push(JSON.parse(line) as Line);
        },
      },
    });
    apps.push(instance);
    return { instance, lines, raw, denied: () => lines.filter((line) => line.security === 'denied') };
  }
  // DB가 "없거나 볼 수 없는 업무"라고 답하는 로그인한 사용자.
  const memberOfNothing = () =>
    fakePool((text) => {
      if (text.includes('mandu.task_detail')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    });

  it('로그인하지 않은 요청의 거절(401)을 찾을 수 있는 표시와 함께 경고로 남긴다', async () => {
    const { instance, denied } = await logged();
    await instance.inject({ method: 'GET', url: `${TASK_URL}?probe=1` });
    expect(denied()).toHaveLength(1);
    expect(denied()[0]).toMatchObject({ level: 40, security: 'denied', reason: 'unauthenticated', statusCode: 401, method: 'GET', path: TASK_URL, route: '/api/v1/tasks/:task' });
    // 누구인지 모르는 요청에는 사용자를 적지 않는다.
    expect(denied()[0]).not.toHaveProperty('user');
  });

  it('권한이 없는 요청의 거절(403)에는 로그인한 사용자의 공개 id가 함께 남는다', async () => {
    const { instance, lines, denied } = await logged({}, memberOfNothing());
    const response = await instance.inject({ method: 'GET', url: TASK_URL, headers: { cookie: SESSION_COOKIE } });
    expect(response.statusCode).toBe(403);
    expect(denied()).toHaveLength(1);
    expect(denied()[0]).toMatchObject({ level: 40, security: 'denied', reason: 'forbidden', statusCode: 403, user: USER_PUBLIC_ID });
    // 요청이 끝났다는 기록에도 사용자가 남는다. 같은 요청의 기록은 요청 번호로 묶인다.
    const completed = lines.find((line) => line.msg === 'request completed');
    expect(completed).toMatchObject({ user: USER_PUBLIC_ID, reqId: denied()[0]!.reqId });
  });

  it('다른 사이트에서 온 쓰기 요청의 거절(403)도 남긴다', async () => {
    const { instance, denied } = await logged();
    await instance.inject({ method: 'POST', url: '/auth/logout', headers: { origin: 'https://evil.example' } });
    expect(denied().map((line) => [line.reason, line.statusCode, line.path])).toEqual([['forbidden', 403, '/auth/logout']]);
  });

  it('요청 수 제한에 걸린 응답(429)을 남긴다', async () => {
    const { instance, denied } = await logged({ MANDU_RATE_LIMIT_PER_MINUTE: '2' });
    for (let attempt = 0; attempt < 3; attempt += 1) await instance.inject({ method: 'GET', url: '/api/v1/nothing' });
    expect(denied().map((line) => [line.level, line.reason, line.statusCode])).toEqual([[40, 'rate_limited', 429]]);
  });

  it('통과한 요청에는 거절 표시를 붙이지 않고, 로그인한 사용자는 남긴다', async () => {
    const { instance, lines, denied } = await logged({}, fakePool(() => undefined));
    expect((await instance.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    expect((await instance.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: SESSION_COOKIE } })).statusCode).toBe(200);
    expect(denied()).toEqual([]);
    const completed = lines.filter((line) => line.msg === 'request completed');
    expect(completed.map((line) => line.user)).toEqual([undefined, USER_PUBLIC_ID]);
  });

  it('세션 값, 쿠키, 본문, 주소의 질의 값은 기록에 넣지 않는다', async () => {
    const { instance, raw } = await logged({}, memberOfNothing());
    const token = SESSION_COOKIE.split('=')[1]!;
    await instance.inject({ method: 'GET', url: `${TASK_URL}?code=query-secret-1`, headers: { cookie: SESSION_COOKIE, authorization: 'Bearer header-secret-2' } });
    await instance.inject({ method: 'GET', url: '/auth/callback?code=query-secret-3&state=query-secret-4', headers: { cookie: `__Host-mandu_login=${token}` } });
    await instance.inject({
      method: 'POST',
      url: `${TASK_URL}/delete`,
      headers: { origin: 'https://evil.example', cookie: SESSION_COOKIE, 'content-type': 'application/json' },
      payload: { update: { operationId: 'body-secret-5', expectedVersion: 1 }, params: {} },
    });
    const all = raw.join('');
    expect(all).toContain('request completed');
    for (const secret of [token, 'query-secret', 'header-secret', 'body-secret', 'session-secret-value', 'secret-value']) expect(all, secret).not.toContain(secret);
  });
});

describe('요청 수 제한', () => {
  it('로그인 경로는 같은 주소에서 한도를 넘으면 429와 다시 시도할 시간을 돌려준다', async () => {
    const instance = await app({ MANDU_AUTH_RATE_LIMIT_PER_MINUTE: '3' });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      statuses.push((await instance.inject({ method: 'GET', url: '/auth/login' })).statusCode);
    }
    expect(statuses).toEqual([500, 500, 500, 429, 429]);

    const limited = await instance.inject({ method: 'GET', url: '/auth/login' });
    const body = parseMessage(limited.json());
    expect(body).toMatchObject({ kind: 'error', code: 'rate_limited' });
    expect(body.kind === 'error' && body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('로그인 경로의 한도는 다른 경로에 영향을 주지 않고, 전체 한도는 따로 적용된다', async () => {
    const instance = await app({ MANDU_AUTH_RATE_LIMIT_PER_MINUTE: '1', MANDU_RATE_LIMIT_PER_MINUTE: '4' });
    await instance.inject({ method: 'GET', url: '/auth/login' });
    expect((await instance.inject({ method: 'GET', url: '/auth/login' })).statusCode).toBe(429);

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      statuses.push((await instance.inject({ method: 'GET', url: '/api/v1/me' })).statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
  });

  it('서버 상태 확인은 제한하지 않는다', async () => {
    const instance = await app({ MANDU_RATE_LIMIT_PER_MINUTE: '1' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await instance.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    }
  });
});

describe('상태를 바꾸는 요청의 출처 확인', () => {
  it.each([
    ['출처 없음', {}],
    ['다른 사이트', { origin: 'https://evil.example' }],
    ['같은 호스트의 http', { origin: 'http://mandu.example' }],
    ['하위 도메인', { origin: 'https://app.mandu.example' }],
    ['포트가 다름', { origin: 'https://mandu.example:8443' }],
    ['null 출처', { origin: 'null' }],
  ])('%s이면 거절한다', async (_name, headers) => {
    const response = await (await app()).inject({ method: 'POST', url: '/auth/logout', headers });
    expect(response.statusCode).toBe(403);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'forbidden' });
  });

  it('Mandu 화면에서 보낸 요청은 통과한다', async () => {
    const response = await (await app()).inject({ method: 'POST', url: '/auth/logout', headers: { origin: 'https://mandu.example' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ redirectTo: 'https://login.example/realms/mandu/protocol/openid-connect/logout?client_id=mandu-web' });
    expect(String(response.headers['set-cookie'])).toContain('__Host-mandu_session=;');
  });

  it('상한을 넘는 본문은 413으로 거절한다', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { origin: 'https://mandu.example', 'content-type': 'application/json' },
      payload: JSON.stringify({ filler: 'x'.repeat(300 * 1024) }),
    });
    expect(response.statusCode).toBe(413);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'too_large' });
  });

  it('지원하지 않는 본문 형식은 서버 오류가 아니라 요청 오류로 거절한다', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { origin: 'https://mandu.example', 'content-type': 'text/xml' },
      payload: '<a/>',
    });
    expect(response.statusCode).toBe(415);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
  });

  it('그림 형식의 본문은 그림을 올리는 경로 밖에서는 읽지 않고 거절한다', async () => {
    const instance = await app();
    // JSON 상한(256 KiB)을 넘는 1MB를 그림이라고 말하고 보낸다. 본문 처리기가 앱 전체에 걸려 있으면 다 읽은 뒤 400이 난다.
    for (const url of ['/api/v1/projects', '/auth/logout', `/api/v1/tasks/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/delete`]) {
      const response = await instance.inject({
        method: 'POST',
        url,
        headers: { origin: 'https://mandu.example', 'content-type': 'image/png' },
        payload: Buffer.alloc(1024 * 1024),
      });
      expect(response.statusCode, url).toBe(415);
      expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
    }
  });

  it('그림을 올리는 경로는 그림이 아닌 형식의 본문을 읽지 않고 거절한다', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: `/api/v1/tasks/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/files?name=a.png`,
      headers: { origin: 'https://mandu.example', 'content-type': 'application/json' },
      payload: JSON.stringify({ filler: 'x'.repeat(300 * 1024) }),
    });
    expect(response.statusCode).toBe(415);
  });

  it('JSON이 아닌 본문은 400으로 거절한다', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { origin: 'https://mandu.example', 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(400);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
  });
});

describe('화면 제공', () => {
  // 화면 폴더 바로 밖에 비밀 파일을 두고, 안에는 숨긴 파일을 둔다.
  const base = mkdtempSync(join(tmpdir(), 'mandu-web-'));
  const webDir = join(base, 'web');
  mkdirSync(join(webDir, 'assets'), { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Mandu</title><div id="root"></div>');
  writeFileSync(join(webDir, 'assets', 'app-abc123.js'), 'console.log("mandu")');
  writeFileSync(join(webDir, '.env'), 'TOKEN=hunter2');
  writeFileSync(join(base, 'secret.env'), 'TOKEN=hunter2');
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const web = () => app({ MANDU_WEB_DIR: webDir });
  const html = { accept: 'text/html,application/xhtml+xml' };

  it('첫 주소와 화면 안의 주소는 같은 화면 파일을 돌려준다', async () => {
    const instance = await web();
    for (const url of ['/', '/projects', '/projects/0191d139-f023-715c-8f17-a68a9b07b5cf', '/wiki/%EA%B2%B0%EC%A0%9C?tab=1']) {
      const response = await instance.inject({ method: 'GET', url, headers: html });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toContain('text/html');
      expect(response.body, url).toContain('<div id="root">');
      // 화면 파일은 저장하지 않게 해 새 버전이 바로 보이게 한다.
      expect(response.headers['cache-control'], url).toBe('no-store');
    }
  });

  it('화면 응답에 다른 출처의 스크립트와 프레임 삽입을 막는 헤더를 붙인다', async () => {
    const response = await (await web()).inject({ method: 'GET', url: '/', headers: html });
    const policy = String(response.headers['content-security-policy']);
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
    expect(response.headers['x-frame-options']).toBe('DENY');
  });

  it('이름에 내용 지문이 들어간 파일은 오래 저장하게 한다', async () => {
    const response = await (await web()).inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('javascript');
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('API와 로그인 경로, 없는 파일에는 화면 파일을 대신 주지 않는다', async () => {
    const instance = await web();
    for (const url of ['/api/v1/nothing', '/api', '/auth/nothing', '/assets/missing.js', '/healthz/extra.js', '/API/v1/me', '//api/v1/me', '/api%2fv1%2fme', '/Auth/login']) {
      const response = await instance.inject({ method: 'GET', url, headers: html });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('<div id="root">');
    }
    // 글자를 %XX로 적은 주소는 같은 API 경로로 처리된다.
    for (const url of ['/api/v1/me', '/%61pi/v1/me']) {
      const me = await instance.inject({ method: 'GET', url, headers: html });
      expect(me.statusCode, url).toBe(401);
    }
  });

  it('화면 폴더 밖의 파일이나 숨긴 파일은 내주지 않는다', async () => {
    const instance = await web();
    for (const url of ['/../secret.env', '/..%2fsecret.env', '/assets/..%2f..%2fsecret.env', '/assets/%2e%2e/%2e%2e/secret.env', '/..%2f..%2f..%2fetc%2fpasswd', '/.env', '/assets/../.env']) {
      const response = await instance.inject({ method: 'GET', url });
      expect(response.body, url).not.toContain('hunter2');
      expect(response.body, url).not.toContain('root:');
    }
  });

  it('화면 폴더의 경로에 assets가 들어 있어도 화면 파일은 저장하지 않게 한다', async () => {
    const nested = join(base, 'assets', 'site');
    mkdirSync(join(nested, 'assets'), { recursive: true });
    writeFileSync(join(nested, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(join(nested, 'assets', 'app-abc123.js'), 'console.log("mandu")');
    const instance = await app({ MANDU_WEB_DIR: nested });

    expect((await instance.inject({ method: 'GET', url: '/', headers: html })).headers['cache-control']).toBe('no-store');
    expect((await instance.inject({ method: 'GET', url: '/projects', headers: html })).headers['cache-control']).toBe('no-store');
    expect((await instance.inject({ method: 'GET', url: '/assets/app-abc123.js' })).headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('화면 폴더를 지정하지 않으면 API만 제공한다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/', headers: html });
    expect(response.statusCode).toBe(404);
    expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
  });
});
