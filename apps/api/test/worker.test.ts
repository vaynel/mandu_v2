import { parseMessage } from '@mandu/contracts';
import { newAgentToken, type Pool } from '@mandu/db';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { loadConfig } from '../src/config.js';
import type { FileStore } from '../src/tasks/files.js';
import { AGENT_PUBLIC_ID, dbError, fakePool, SESSION_COOKIE } from './fake-pool.js';

/* DB 없이 확인하는 워커 주소(/worker/v1)의 공통 처리: 토큰만 받는지, 출처 확인의 예외가 그 주소에만 걸리는지,
   요청 수를 계정으로 세는지, 토큰이 기록에 남지 않는지. 그리고 AI 팀원의 브라우저 세션이 쓰기 전에 거절되는지.
   실제 토큰의 만료와 회수, 권한 규칙은 tests/acceptance/agent-tokens.spec.ts가 DB와 함께 확인한다. */

const env = {
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: 'secret-value',
  MANDU_SESSION_SECRET: 'session-secret-value-of-32-chars!',
  MANDU_LOG_LEVEL: 'silent',
};
const oidc: Oidc = { start: () => Promise.reject(new Error('unused')), finish: () => Promise.reject(new Error('unused')), logoutUrl: () => 'https://login.example/logout' };
const PROJECT = '33333333-3333-4333-8333-333333333333';
const TASK = '44444444-4444-4444-8444-444444444444';
const OPERATION = '55555555-5555-4555-8555-555555555555';
const account = { id: AGENT_PUBLIC_ID, displayName: '시험 AI', kind: 'agent', managedBy: { displayName: '책임지는 사람' } };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const createBody = { update: { operationId: OPERATION, expectedVersion: 0 }, params: { title: '새 업무' } };

const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((instance) => instance.close()));
});

/** 내 계정 조회에만 답하는 DB. 부른 조회문이 seen에 남는다. */
function agentDb(seen: string[] = []): Pool {
  return fakePool((text) => (text.includes('mandu.my_account') ? [{ account }] : undefined), seen);
}

async function app(overrides: Record<string, string> = {}, db: Pool = agentDb(), extra: { lines?: string[]; fileStore?: FileStore } = {}) {
  const instance = await buildApp({
    config: loadConfig({ ...env, ...overrides }),
    pool: db,
    oidc,
    ...(extra.fileStore === undefined ? {} : { fileStore: extra.fileStore }),
    ...(extra.lines === undefined ? {} : { logStream: { write: (line: string) => void extra.lines!.push(line) } }),
  });
  apps.push(instance);
  return instance;
}

describe('워커 주소의 인증', () => {
  it('토큰으로 내 계정을 읽고, 응답에는 정해 둔 칸만 싣는다', async () => {
    const seen: string[] = [];
    const db = fakePool((text) => (text.includes('mandu.my_account') ? [{ account: { ...account, email: 'leak@example.com', managed_by: 7 } }] : undefined), seen);
    const response = await (await app({}, db)).inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(newAgentToken()) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ account });
    // 워커 주소의 요청임을 DB에 알리고 읽기 전용 트랜잭션으로 부른다.
    expect(seen).toContain('begin read only');
    expect(seen.some((text) => text.includes("set_config('mandu.channel'"))).toBe(true);
  });

  it('DB에는 토큰의 원문이 아니라 SHA-256 지문만 넘긴다', async () => {
    const token = newAgentToken();
    const sent: unknown[][] = [];
    const db = {
      query: async (_text: string, params: unknown[] = []) => {
        sent.push(params);
        return { rows: [] };
      },
    } as unknown as Pool;
    expect((await (await app({}, db)).inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(token) })).statusCode).toBe(401);
    expect(sent).toHaveLength(1);
    expect((sent[0]![0] as Buffer).equals(createHash('sha256').update(token).digest())).toBe(true);
    expect(JSON.stringify(sent)).not.toContain(token);
  });

  it.each([
    ['토큰 없음', {}],
    ['세션 쿠키만', { cookie: SESSION_COOKIE }],
    ['접두가 없는 값', bearer('a'.repeat(43))],
    ['길이가 다른 토큰', bearer(`${newAgentToken()}x`)],
    ['Basic 방식', { authorization: `Basic ${newAgentToken()}` }],
    ['소문자 방식 이름', { authorization: `bearer ${newAgentToken()}` }],
    ['허용하지 않는 글자', bearer(`mandu_agt_${'a'.repeat(42)}!`)],
  ])('%s이면 DB를 조회하지 않고 401로 거절한다', async (_name, headers) => {
    const seen: string[] = [];
    const instance = await app({}, agentDb(seen));
    for (const [method, url] of [['GET', '/worker/v1/me'], ['POST', `/worker/v1/projects/${PROJECT}/tasks`]] as const) {
      const response = await instance.inject({ method, url, headers: { ...headers, 'content-type': 'application/json' }, ...(method === 'POST' ? { payload: createBody } : {}) });
      expect(response.statusCode, url).toBe(401);
      expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'unauthenticated' });
    }
    expect(seen).toEqual([]);
  });

  it('DB가 모르는 토큰이라고 답하면 형식이 틀린 토큰과 같은 응답으로 거절한다', async () => {
    const unknown = { query: async () => ({ rows: [] }) } as unknown as Pool;
    const instance = await app({}, unknown);
    const refused = await instance.inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(newAgentToken()) });
    const malformed = await instance.inject({ method: 'GET', url: '/worker/v1/me', headers: bearer('nope') });
    expect(refused.statusCode).toBe(401);
    expect(refused.body).toBe(malformed.body);
  });

  it('인증하지 않은 요청은 본문의 형식을 확인하기 전에 거절한다', async () => {
    const response = await (await app()).inject({ method: 'POST', url: `/worker/v1/projects/${PROJECT}/tasks`, headers: { 'content-type': 'application/json' }, payload: '{"broken"' });
    expect(response.statusCode).toBe(401);
  });

  it('/api/v1은 토큰을 받지 않는다', async () => {
    const seen: string[] = [];
    const instance = await app({}, agentDb(seen));
    const token = newAgentToken();
    for (const headers of [bearer(token), { cookie: `__Host-mandu_session=${token}` }]) {
      expect((await instance.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(401);
    }
    expect(seen).toEqual([]);
  });
});

describe('워커 주소의 출처 확인 예외', () => {
  const post = (headers: Record<string, string>) => ({ method: 'POST' as const, url: `/worker/v1/projects/${PROJECT}/tasks`, headers: { 'content-type': 'application/json', ...headers }, payload: createBody });

  it('워커 주소의 쓰기는 Origin 없이도 토큰으로 받는다', async () => {
    const seen: string[] = [];
    const db = fakePool((text) => {
      if (text.includes('mandu.create_task')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    }, seen);
    const response = await (await app({}, db)).inject(post(bearer(newAgentToken())));
    // 출처 확인이 아니라 DB의 판단까지 간다. 쓰기 트랜잭션에 워커 주소의 길을 건다.
    expect(response.statusCode).toBe(403);
    expect(seen).toContain('begin read write');
    expect(seen.some((text) => text.includes('mandu.create_task'))).toBe(true);
  });

  it('토큰이 없으면 Mandu 화면의 출처와 세션 쿠키를 실어도 거절한다', async () => {
    const response = await (await app()).inject(post({ origin: 'https://mandu.example', cookie: SESSION_COOKIE }));
    expect(response.statusCode).toBe(401);
  });

  it('예외는 등록한 워커 경로에만 걸린다. 없는 워커 주소와 /api/v1의 쓰기는 전처럼 출처로 거절한다', async () => {
    const instance = await app();
    const headers = { ...bearer(newAgentToken()), 'content-type': 'application/json' };
    for (const url of ['/worker/v1/nothing', '/worker/v1/../api/v1/projects', '/worker/v1/%2e%2e/auth/logout', '/api/v1/projects', '/auth/logout', '/api/v1/worker/v1/me']) {
      const response = await instance.inject({ method: 'POST', url, headers, payload: createBody });
      expect(response.statusCode, url).toBe(403);
    }
  });

  it('다른 출처에 응답을 열어 주는 헤더를 내보내지 않는다', async () => {
    const instance = await app();
    const responses = [
      await instance.inject({ method: 'GET', url: '/worker/v1/me', headers: { ...bearer(newAgentToken()), origin: 'https://evil.example' } }),
      await instance.inject({ method: 'OPTIONS', url: '/worker/v1/me', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } }),
    ];
    expect(responses[0]!.statusCode).toBe(200);
    expect(responses[1]!.statusCode).toBe(404);
    for (const response of responses) expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
  });

  it('워커 주소의 응답에도 보안 헤더를 붙이고 화면 파일을 대신 주지 않는다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(newAgentToken()) });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['strict-transport-security']).toBe('max-age=31536000');
    const missing = await (await app()).inject({ method: 'GET', url: '/worker/v1/settings' });
    expect(missing.statusCode).toBe(404);
    expect(parseMessage(missing.json())).toMatchObject({ kind: 'error', code: 'invalid_request' });
  });
});

describe('워커 주소의 요청 수 제한', () => {
  const me = (token: string, remoteAddress: string) => ({ method: 'GET' as const, url: '/worker/v1/me', headers: bearer(token), remoteAddress });

  it('보낸 주소가 아니라 AI 팀원 계정으로 센다. 주소를 바꿔도 한도에 걸리고 다른 계정은 걸리지 않는다', async () => {
    const instance = await app({ MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '3' });
    const [first, second] = [newAgentToken(), newAgentToken()];
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) statuses.push((await instance.inject(me(first, `10.0.0.${attempt + 1}`))).statusCode);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);

    const limited = await instance.inject(me(first, '10.0.1.1'));
    const body = parseMessage(limited.json());
    expect(body).toMatchObject({ kind: 'error', code: 'rate_limited' });
    expect(body.kind === 'error' && body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // 같은 주소에서 온 다른 계정의 요청은 따로 센다.
    expect((await instance.inject(me(second, '10.0.0.1'))).statusCode).toBe(200);
  });

  it('쓰기는 더 낮은 한도를 따로 센다', async () => {
    const db = fakePool((text) => {
      if (text.includes('mandu.my_account')) return [{ account }];
      if (text.includes('mandu.create_task')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    });
    const instance = await app({ MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '10', MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE: '2' }, db);
    const token = newAgentToken();
    const write = () => instance.inject({ method: 'POST', url: `/worker/v1/projects/${PROJECT}/tasks`, headers: { ...bearer(token), 'content-type': 'application/json' }, payload: createBody });
    expect([(await write()).statusCode, (await write()).statusCode, (await write()).statusCode]).toEqual([403, 403, 429]);
    // 읽기는 아직 된다.
    expect((await instance.inject(me(token, '10.0.0.1'))).statusCode).toBe(200);
  });

  it('토큰을 확인하기 전의 요청은 보낸 주소로 센다. 틀린 토큰을 되풀이해 보내면 그 주소가 막힌다', async () => {
    const unknown = { query: async () => ({ rows: [] }) } as unknown as Pool;
    const instance = await app({ MANDU_RATE_LIMIT_PER_MINUTE: '3' }, unknown);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) statuses.push((await instance.inject(me(newAgentToken(), '10.9.9.9'))).statusCode);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});

describe('워커 주소의 요청 기록', () => {
  it('토큰과 그 지문은 통과, 거절, 내부 오류, 요청 수 초과의 어느 기록에도 남지 않고, 계정의 공개 id가 남는다', async () => {
    const lines: string[] = [];
    const token = newAgentToken();
    const wrong = newAgentToken();
    const db = fakePool((text) => {
      if (text.includes('mandu.my_account')) return [{ account }];
      if (text.includes('mandu.task_detail')) throw new Error(`db failed for ${TASK}`);
      return undefined;
    });
    const instance = await app({ MANDU_LOG_LEVEL: 'info', MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '3' }, db, { lines });
    expect((await instance.inject({ method: 'GET', url: `/worker/v1/me?token=${token}`, headers: bearer(token) })).statusCode).toBe(400);
    expect((await instance.inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(token) })).statusCode).toBe(200);
    expect((await instance.inject({ method: 'GET', url: `/worker/v1/tasks/${TASK}`, headers: bearer(token) })).statusCode).toBe(500);
    expect((await instance.inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(token) })).statusCode).toBe(429);
    // 없는 토큰이라고 DB가 답한 경우. 세션 쿠키를 함께 실어도 쿠키는 읽지 않는다.
    const none = await app({ MANDU_LOG_LEVEL: 'info' }, { query: async () => ({ rows: [] }) } as unknown as Pool, { lines });
    expect((await none.inject({ method: 'GET', url: '/worker/v1/me', headers: { authorization: `Bearer ${wrong}`, cookie: SESSION_COOKIE } })).statusCode).toBe(401);
    expect((await none.inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(wrong) })).statusCode).toBe(401);

    const all = lines.join('');
    expect(all).toContain('request completed');
    expect(all).toContain('request failed');
    for (const secret of [token, wrong, token.slice(10), wrong.slice(10), 'mandu_agt_', 'Bearer', SESSION_COOKIE.split('=')[1]!]) expect(all, secret).not.toContain(secret);
    for (const value of [token, wrong]) {
      const hash = createHash('sha256').update(value).digest();
      for (const text of [hash.toString('hex'), hash.toString('base64'), hash.toString('base64url')]) expect(all).not.toContain(text);
    }
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.filter((line) => line.msg === 'request completed' && line.user === AGENT_PUBLIC_ID && line.via === 'agent-token').length).toBe(4);
    // 거절은 보안 사건으로 남는다. 누구인지 모르는 요청에는 사용자를 적지 않는다.
    const denied = parsed.filter((line) => line.security === 'denied');
    expect(denied.map((line) => [line.reason, line.user])).toEqual([['rate_limited', AGENT_PUBLIC_ID], ['unauthenticated', undefined], ['unauthenticated', undefined]]);
  });
});

describe('AI 팀원의 브라우저 세션', () => {
  /** 세션 조회에 AI 팀원 계정으로 답하는 DB. */
  function agentSessionDb(seen: string[]): Pool {
    const query = async (text: string) => {
      seen.push(text);
      if (text.includes('mandu.find_session')) {
        return { rows: [{ user_id: '9', public_id: AGENT_PUBLIC_ID, display_name: '시험 AI', is_install_admin: false, can_create_projects: false, kind: 'agent' }] };
      }
      return { rows: [] };
    };
    return { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
  }
  const headers = { cookie: SESSION_COOKIE, origin: 'https://mandu.example', 'content-type': 'application/json' };

  it('읽기는 되고, 쓰기는 DB 함수를 부르기 전에 고정된 사유로 거절한다', async () => {
    const seen: string[] = [];
    const instance = await app({}, agentSessionDb(seen));
    const me = await instance.inject({ method: 'GET', url: '/api/v1/me', headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.kind).toBe('agent');

    seen.length = 0;
    for (const [method, url, payload] of [
      ['POST', `/api/v1/projects/${PROJECT}/tasks`, createBody],
      ['PATCH', `/api/v1/tasks/${TASK}`, { update: { operationId: OPERATION, expectedVersion: 1 }, params: { title: '고친 제목' } }],
      ['POST', `/api/v1/tasks/${TASK}/delete`, { update: { operationId: OPERATION, expectedVersion: 1 }, params: {} }],
      ['POST', `/api/v1/projects/${PROJECT}/leave`, { update: { operationId: OPERATION, expectedVersion: 1 }, params: {} }],
    ] as const) {
      const response = await instance.inject({ method, url, headers, payload });
      expect(response.statusCode, url).toBe(400);
      expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'invalid_request', message: 'session.read_only' });
    }
    // 세션을 찾는 조회 말고는 DB에 아무것도 보내지 않았다.
    expect(seen.every((text) => text.includes('mandu.find_session'))).toBe(true);
  });

  it('그림 올리기도 쓰기다. 저장소에 아무것도 쓰지 않고 거절한다', async () => {
    const seen: string[] = [];
    const puts: number[] = [];
    const fileStore: FileStore = {
      put: async (bytes) => {
        puts.push(bytes.length);
        return { key: '66666666-6666-4666-8666-666666666666', sha256: Buffer.alloc(32) };
      },
      open: async () => null,
      remove: async () => undefined,
    };
    const instance = await app({}, agentSessionDb(seen), { fileStore });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const response = await instance.inject({ method: 'POST', url: `/api/v1/tasks/${TASK}/files?name=a.png`, headers: { ...headers, 'content-type': 'image/png' }, payload: png });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe('session.read_only');
    expect(puts).toEqual([]);
    expect(seen.some((text) => text.includes('check_task_attach'))).toBe(false);
  });
});
