import { parseMessage } from '@mandu/contracts';
import type { Pool } from '@mandu/db';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { loadConfig } from '../src/config.js';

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
