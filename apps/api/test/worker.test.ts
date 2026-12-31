import { parseMessage } from '@mandu/contracts';
import { newAgentToken, newEnrollmentCode, type Pool } from '@mandu/db';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { loadConfig } from '../src/config.js';
import type { FileStore } from '../src/tasks/files.js';
import { AGENT_PUBLIC_ID, dbError, DEVICE_PUBLIC_ID, fakePool, SESSION_COOKIE, TOKEN_EXPIRES_AT } from './fake-pool.js';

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
const oidc: Oidc = {
  start: () => Promise.reject(new Error('unused')),
  refresh: () => Promise.reject(new Error('unused')),
  finish: () => Promise.reject(new Error('unused')),
  logoutUrl: () => 'https://login.example/logout',
};
const PROJECT = '33333333-3333-4333-8333-333333333333';
const TASK = '44444444-4444-4444-8444-444444444444';
const OPERATION = '55555555-5555-4555-8555-555555555555';
const account = { id: AGENT_PUBLIC_ID, displayName: '시험 AI', kind: 'agent', managedBy: { displayName: '책임지는 사람' } };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const createBody = { update: { operationId: OPERATION, expectedVersion: 0 }, params: { title: '새 업무' } };

const SIGNAL = { session: Buffer.alloc(32, 7).toString('base64url'), tool: 'claude-code', signal: 'activity', at: '2026-12-27T03:00:00.000Z' };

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

it('워커 API는 지금까지의 시각과 90일을 넘긴 기한을 저장 함수에 넘기지 않는다', async () => {
  const seen: string[] = [];
  const instance = await app({}, agentDb(seen));
  const headers = bearer(newAgentToken());
  for (const delta of [-1, 0, 91 * 86_400_000]) {
    const params = {
      question: '언제 알릴까요?', background: '기한이 있습니다', blocking: false,
      options: ['하루 전', '이틀 전'].map((name) => ({ name, impact: '알림', reversible: true })),
      recommended: 1, recommendReason: '기억하기 쉽습니다', dueAt: new Date(Date.now() + delta).toISOString(),
    };
    const response = await instance.inject({
      method: 'POST', url: `/worker/v1/tasks/${TASK}/decision-requests`, headers, payload: { update: createBody.update, params },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request', message: 'decision.due_invalid' });
  }
  expect(seen.some((sql) => sql.includes('mandu.request_decision'))).toBe(false);
});

describe('워커 주소의 인증', () => {
  it('토큰으로 내 계정을 읽고, 응답에는 정해 둔 칸만 싣는다', async () => {
    const seen: string[] = [];
    const db = fakePool((text) => (text.includes('mandu.my_account') ? [{ account: { ...account, email: 'leak@example.com', managed_by: 7 } }] : undefined), seen);
    const response = await (await app({}, db)).inject({ method: 'GET', url: '/worker/v1/me', headers: bearer(newAgentToken()) });
    expect(response.statusCode).toBe(200);
    // 토큰이 묶인 서버는 번호와 이름만 싣는다. 내부 번호는 싣지 않는다.
    expect(response.json()).toEqual({ account, progressHandoff: true, device: { id: DEVICE_PUBLIC_ID, name: 'dev-host' } });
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

  it('훅의 신호는 도구와 따로 센다. 신호가 한도에 닿아도 도구의 쓰기가 되고, 도구가 한도에 닿아도 신호가 된다', async () => {
    const db = fakePool((text) => {
      if (text.includes('mandu.agent_signal')) return [{ result: { taskId: null, progressDue: false } }];
      if (text.includes('mandu.create_task')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    });
    const instance = await app({ MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '2', MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE: '2', MANDU_WORKER_SIGNAL_RATE_LIMIT_PER_MINUTE: '3' }, db);
    const token = newAgentToken();
    const post = async (url: string, payload: object) => (await instance.inject({ method: 'POST', url, headers: { ...bearer(token), 'content-type': 'application/json' }, payload })).statusCode;
    const signal = () => post('/worker/v1/agent-signals', SIGNAL);
    const write = () => post(`/worker/v1/projects/${PROJECT}/tasks`, createBody);
    expect([await signal(), await signal(), await signal(), await signal()]).toEqual([200, 200, 200, 429]);
    expect([await write(), await write(), await write()]).toEqual([403, 403, 429]);
  });

  it('토큰을 확인하기 전의 요청은 보낸 주소로 센다. 틀린 토큰을 되풀이해 보내면 그 주소가 막힌다', async () => {
    const unknown = { query: async () => ({ rows: [] }) } as unknown as Pool;
    const instance = await app({ MANDU_RATE_LIMIT_PER_MINUTE: '3' }, unknown);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) statuses.push((await instance.inject(me(newAgentToken(), '10.9.9.9'))).statusCode);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});

describe('훅의 신호', () => {
  const send = async (payload: object, seen: string[] = []) => {
    const instance = await app({}, fakePool((text) => (text.includes('mandu.agent_signal') ? [{ result: { taskId: TASK, progressDue: false, taskTitle: '새면 안 되는 값' } }] : undefined), seen));
    return instance.inject({ method: 'POST', url: '/worker/v1/agent-signals', headers: { ...bearer(newAgentToken()), 'content-type': 'application/json' }, payload });
  };

  it('정해 둔 칸만 받고, 응답에는 이어졌는지와 청할 때인지만 싣는다. 요청 기록에 쌓지 않는다', async () => {
    const seen: string[] = [];
    const response = await send(SIGNAL, seen);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ taskId: TASK, progressDue: false });
    expect(seen).toContain('begin read write');
    expect(seen.some((text) => text.includes('mandu.operations'))).toBe(false);
  });

  it('세 도구의 신호를 받고 도구의 종류를 그대로 넘긴다', async () => {
    for (const tool of ['claude-code', 'codex', 'antigravity']) expect((await send({ ...SIGNAL, tool })).statusCode, tool).toBe(200);
  });

  it.each([
    ['폴더', { cwd: '/home/me' }],
    ['대화 파일', { transcript_path: '/x' }],
    ['마지막 답', { last_assistant_message: 'x' }],
    ['도구의 이름', { toolName: 'Bash' }],
    ['연결이 아닌데 업무', { taskId: TASK }],
    ['업무 없는 연결', { signal: 'link' }],
    ['모르는 신호', { signal: 'prompt' }],
    ['모르는 도구', { tool: 'cursor' }],
    ['도구의 세션 번호 그대로', { session: '0b5f0a52-0000-4000-8000-00000000beef' }],
    ['시각이 아님', { at: 'yesterday' }],
    ['범위를 벗어난 해', { at: '0000-01-01T00:00:00Z' }],
    ['표준시가 아닌 시각', { at: '2026-12-27T03:00:00.000+23:59' }],
    ['없는 날', { at: '2026-02-30T03:00:00.000Z' }],
    ['없는 시', { at: '2026-12-27T24:30:00.000Z' }],
  ])('%s이면 DB에 넘기지 않고 거절한다', async (_name, extra) => {
    const seen: string[] = [];
    expect((await send({ ...SIGNAL, ...extra }, seen)).statusCode).toBe(400);
    expect(seen.some((text) => text.includes('mandu.agent_signal'))).toBe(false);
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

describe('구성원 목록', () => {
  const url = `/worker/v1/projects/${PROJECT}/members`;

  it('계정 id, 이름, 종류, 역할, 나인지만 싣고, 책임지는 사람과 이메일은 싣지 않는다', async () => {
    const rows = [
      { id: PROJECT, displayName: '소유자', role: 'owner', kind: 'human', managedBy: null, email: 'leak@example.com' },
      { id: AGENT_PUBLIC_ID, displayName: '시험 AI', role: 'member', kind: 'agent', managedBy: { displayName: '책임지는 사람' } },
    ];
    const seen: string[] = [];
    const db = fakePool((text, params) => (text.includes('mandu.project_members') && params[0] === PROJECT ? [{ members: rows }] : undefined), seen);
    const response = await (await app({}, db)).inject({ method: 'GET', url, headers: bearer(newAgentToken()) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      members: [
        { id: PROJECT, displayName: '소유자', kind: 'human', role: 'owner', isMe: false },
        { id: AGENT_PUBLIC_ID, displayName: '시험 AI', kind: 'agent', role: 'member', isMe: true },
      ],
    });
    expect(seen).toContain('begin read only');
  });

  it('DB 함수가 거절하면 403이고, 토큰이 없으면 401, 질의 값이 있으면 400이다', async () => {
    const instance = await app({}, fakePool((text) => { if (text.includes('mandu.project_members')) throw dbError('MD403', 'Not found or not allowed'); return undefined; }));
    const refused = await instance.inject({ method: 'GET', url, headers: bearer(newAgentToken()) });
    expect([refused.statusCode, refused.json().code]).toEqual([403, 'forbidden']);
    expect((await instance.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await instance.inject({ method: 'GET', url: `${url}?role=owner`, headers: bearer(newAgentToken()) })).statusCode).toBe(400);
  });
});

describe('토큰이 묶인 서버', () => {
  /** 조회문과 넘긴 값을 함께 남기는 DB. */
  function recordingDb(sent: Array<[string, readonly unknown[]]>): Pool {
    return fakePool((text, params) => {
      sent.push([text, params]);
      if (text.includes('mandu.my_account')) return [{ account }];
      if (text.includes('mandu.create_task')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    });
  }

  it('읽기와 쓰기의 범위에 인증이 찾은 서버의 번호를 건다. 요청이 보낸 값으로는 바뀌지 않는다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const instance = await app({}, recordingDb(sent));
    const headers = { ...bearer(newAgentToken()), 'x-mandu-device': '999', 'content-type': 'application/json' };
    expect((await instance.inject({ method: 'GET', url: '/worker/v1/me', headers })).statusCode).toBe(200);
    expect((await instance.inject({ method: 'POST', url: `/worker/v1/projects/${PROJECT}/tasks`, headers, payload: createBody })).statusCode).toBe(403);
    const scopes = sent.filter(([text]) => text.includes("set_config('mandu.device_id'"));
    expect(scopes).toHaveLength(2);
    for (const [, params] of scopes) expect(params[2]).toBe('41');
    // 본문에 서버를 적어 보내면 형식 오류로 거절한다(정의하지 않은 칸).
    const forged = await instance.inject({ method: 'POST', url: `/worker/v1/projects/${PROJECT}/tasks`, headers, payload: { ...createBody, deviceId: '999' } });
    expect(forged.statusCode).toBe(400);
  });

  it('브라우저 세션의 범위에는 서버를 걸지 않는다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const instance = await app({}, recordingDb(sent));
    await instance.inject({ method: 'GET', url: '/api/v1/agents', headers: { cookie: SESSION_COOKIE } });
    const scopes = sent.filter(([text]) => text.includes("set_config('mandu.device_id'"));
    expect(scopes).toHaveLength(1);
    expect(scopes[0]![1][2]).toBe('');
  });

  it('내 서버 조회는 서버의 번호, 이름과 토큰이 끝나는 때만 싣는다', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/worker/v1/device', headers: bearer(newAgentToken()) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ device: { id: DEVICE_PUBLIC_ID, name: 'dev-host', tokenExpiresAt: TOKEN_EXPIRES_AT.toISOString() } });
    expect((await (await app()).inject({ method: 'GET', url: '/worker/v1/device' })).statusCode).toBe(401);
    expect((await (await app()).inject({ method: 'GET', url: '/worker/v1/device?x=1', headers: bearer(newAgentToken()) })).statusCode).toBe(400);
  });
});

describe('토큰의 교체 발급', () => {
  const rotateBody = (token: string) => ({ update: { operationId: OPERATION, expectedVersion: 0 }, params: { tokenHash: createHash('sha256').update(token).digest('base64url') } });
  const json = { 'content-type': 'application/json' };

  it('DB에는 인증한 토큰의 지문과 다음 토큰의 지문만 넘기고, 응답에는 만료만 싣는다. 요청 번호 기록에도 원문이 없다', async () => {
    const current = newAgentToken();
    const next = newAgentToken();
    const sent: Array<[string, readonly unknown[]]> = [];
    const db = fakePool((text, params) => {
      sent.push([text, params]);
      return text.includes('mandu.rotate_agent_token') ? [{ token: { expiresAt: '2027-02-20T00:00:00.000Z', tokenId: 9 } }] : undefined;
    });
    const response = await (await app({}, db)).inject({ method: 'POST', url: '/worker/v1/device/token', headers: { ...bearer(current), ...json }, payload: rotateBody(next) });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({ token: { expiresAt: '2027-02-20T00:00:00.000Z' } });
    const call = sent.find(([text]) => text.includes('mandu.rotate_agent_token'))!;
    expect((call[1][0] as Buffer).equals(createHash('sha256').update(current).digest())).toBe(true);
    expect((call[1][1] as Buffer).equals(createHash('sha256').update(next).digest())).toBe(true);
    // 워커 주소의 쓰기 범위(서버 번호 포함)에서 부른다.
    const scope = sent.find(([text]) => text.includes("set_config('mandu.device_id'"))!;
    expect([scope[1][1], scope[1][2]]).toEqual(['worker', '41']);
    const all = JSON.stringify(sent.map(([text, params]) => [text, params.map((value) => (Buffer.isBuffer(value) ? '[지문]' : value))]));
    for (const secret of [current, next, current.slice(10), next.slice(10)]) expect(all).not.toContain(secret);
  });

  it('토큰이 없거나 쿠키만 있으면 401이고, 토큰의 원문이나 정의하지 않은 칸, 질의 값, 형식이 다른 지문은 DB를 부르지 않고 400이다', async () => {
    const seen: string[] = [];
    const db = fakePool((text) => (text.includes('mandu.rotate_agent_token') ? [{ token: { expiresAt: 'x' } }] : undefined), seen);
    const instance = await app({}, db);
    const next = newAgentToken();
    expect((await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers: json, payload: rotateBody(next) })).statusCode).toBe(401);
    expect((await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers: { ...json, cookie: SESSION_COOKIE, origin: env.MANDU_PUBLIC_URL }, payload: rotateBody(next) })).statusCode).toBe(401);
    const headers = { ...bearer(newAgentToken()), ...json };
    const good = rotateBody(next);
    for (const [url, payload] of [
      ['/worker/v1/device/token?x=1', good],
      ['/worker/v1/device/token', { ...good, params: { ...good.params, token: next } }],
      ['/worker/v1/device/token', { ...good, params: { tokenHash: next } }],
      ['/worker/v1/device/token', { ...good, params: { ...good.params, deviceId: DEVICE_PUBLIC_ID } }],
      ['/worker/v1/device/token', { ...good, params: { ...good.params, accountId: AGENT_PUBLIC_ID } }],
      // 43자이지만 SHA-256 지문을 적는 방법이 아닌 값(마지막 글자의 남는 비트).
      ['/worker/v1/device/token', { ...good, params: { tokenHash: `${'A'.repeat(42)}B` } }],
      ['/worker/v1/device/token', { ...good, update: { ...good.update, expectedVersion: 1 } }],
    ] as const) {
      const response = await instance.inject({ method: 'POST', url, headers, payload });
      expect(response.statusCode, `${url} ${JSON.stringify(payload)}`).toBe(400);
    }
    expect(seen.some((text) => text.includes('mandu.rotate_agent_token'))).toBe(false);
  });

  it('DB가 거절하면 없는 대상과 같은 403이나 고정된 사유의 400으로 답한다', async () => {
    let code: 'MD403' | 'MD400' = 'MD403';
    const db = fakePool((text) => {
      if (text.includes('mandu.rotate_agent_token')) throw dbError(code, code === 'MD403' ? 'Not found or not allowed' : 'agent.token_limit');
      return undefined;
    });
    const instance = await app({}, db);
    const headers = { ...bearer(newAgentToken()), ...json };
    expect((await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers, payload: rotateBody(newAgentToken()) })).statusCode).toBe(403);
    code = 'MD400';
    const limited = await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers, payload: { ...rotateBody(newAgentToken()), update: { operationId: PROJECT, expectedVersion: 0 } } });
    expect(limited.statusCode).toBe(400);
    expect(limited.json().message).toBe('agent.token_limit');
  });

  it('토큰과 두 지문은 성공과 거절의 어느 기록에도 남지 않고, 교체한 계정과 서버의 공개 id가 남는다', async () => {
    const lines: string[] = [];
    const current = newAgentToken();
    const next = newAgentToken();
    const db = fakePool((text) => (text.includes('mandu.rotate_agent_token') ? [{ token: { expiresAt: '2027-02-20T00:00:00.000Z' } }] : undefined));
    const instance = await app({ MANDU_LOG_LEVEL: 'info' }, db, { lines });
    const headers = { ...bearer(current), ...json };
    expect((await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers, payload: rotateBody(next) })).statusCode).toBe(201);
    expect((await instance.inject({ method: 'POST', url: '/worker/v1/device/token', headers, payload: { ...rotateBody(next), params: { tokenHash: next } } })).statusCode).toBe(400);
    const all = lines.join('\n');
    const hashes = [current, next].flatMap((token) => [createHash('sha256').update(token).digest('base64url'), createHash('sha256').update(token).digest('hex')]);
    for (const secret of [current, next, current.slice(10), next.slice(10), ...hashes, 'mandu_agt_', 'Bearer']) expect(all, secret).not.toContain(secret);
    const rotated = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.security === 'token_rotated');
    expect(rotated).toMatchObject({ user: AGENT_PUBLIC_ID, device: DEVICE_PUBLIC_ID, via: 'agent-token' });
  });
});

describe('등록 경로', () => {
  const ENROLLED = {
    device_id: DEVICE_PUBLIC_ID,
    device_name: 'dev3',
    account_id: AGENT_PUBLIC_ID,
    display_name: '시험 AI',
    manager_name: '책임지는 사람',
    expires_at: TOKEN_EXPIRES_AT,
  };
  const tokenHashOf = (token: string) => createHash('sha256').update(token).digest('base64url');
  const body = (code: string = newEnrollmentCode(), token: string = newAgentToken()) => ({ code, tokenHash: tokenHashOf(token), host: 'dev3.internal', clientVersion: '0.0.0+test' });
  const enroll = (payload: unknown, headers: Record<string, string> = {}, remoteAddress = '10.1.1.1', url = '/worker/v1/enrollments') =>
    ({ method: 'POST' as const, url, headers: { 'content-type': 'application/json', ...headers }, payload: payload as object, remoteAddress });

  /** 등록 함수에 답하는 DB. 부른 조회문과 넘긴 값을 남긴다. */
  function enrollDb(sent: Array<[string, readonly unknown[]]>, answer: 'ok' | 'none' = 'ok'): Pool {
    return fakePool((text, params) => {
      sent.push([text, params]);
      return text.includes('mandu.redeem_agent_enrollment') && answer === 'ok' ? [ENROLLED] : undefined;
    });
  }

  it('Origin 없이 코드로 받고, DB에는 코드와 토큰의 지문만 넘기며, 응답에는 서버와 계정의 정해 둔 칸만 싣는다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const code = newEnrollmentCode();
    const token = newAgentToken();
    const response = await (await app({}, enrollDb(sent))).inject(enroll(body(code, token)));
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      device: { id: DEVICE_PUBLIC_ID, name: 'dev3' },
      account: { id: AGENT_PUBLIC_ID, displayName: '시험 AI', managedBy: { displayName: '책임지는 사람' } },
      expiresAt: TOKEN_EXPIRES_AT.toISOString(),
    });
    // 부른 것은 등록 함수 하나다. 세션도 토큰도 찾지 않는다.
    expect(sent).toHaveLength(1);
    const [text, params] = sent[0]!;
    expect(text).toContain('mandu.redeem_agent_enrollment');
    expect((params[0] as Buffer).equals(createHash('sha256').update(code).digest())).toBe(true);
    expect((params[1] as Buffer).equals(createHash('sha256').update(token).digest())).toBe(true);
    expect(params.slice(2)).toEqual(['dev3.internal', '0.0.0+test']);
    expect(JSON.stringify(sent)).not.toContain(code);
    expect(response.body).not.toMatch(/mandu_enr_|mandu_agt_|tokenHash/);
  });

  it('DB가 받지 않은 코드는 사유와 상관없이 같은 401이고, 세션 쿠키나 토큰을 함께 실어도 읽지 않는다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const instance = await app({}, enrollDb(sent, 'none'));
    const bodies = new Set<string>();
    for (const headers of [{}, { cookie: SESSION_COOKIE }, bearer(newAgentToken()), { cookie: SESSION_COOKIE, ...bearer(newAgentToken()) }]) {
      const response = await instance.inject(enroll(body(), headers));
      expect(response.statusCode).toBe(401);
      expect(parseMessage(response.json())).toMatchObject({ kind: 'error', code: 'unauthenticated' });
      bodies.add(response.body);
    }
    expect(bodies.size).toBe(1);
    expect(sent.every(([text]) => text.includes('mandu.redeem_agent_enrollment'))).toBe(true);
    expect(sent).toHaveLength(4);
  });

  it('Origin이 실려 오면 Mandu 화면의 출처라도 DB를 부르지 않고 403으로 거절한다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const instance = await app({}, enrollDb(sent));
    for (const origin of ['https://evil.example', 'https://mandu.example', 'null']) {
      expect((await instance.inject(enroll(body(), { origin }))).statusCode, origin).toBe(403);
    }
    expect(sent).toEqual([]);
  });

  it('질의 값, 정의하지 않은 칸(계정, 서버 이름, 토큰 원문), 형식이 다른 코드와 지문은 DB를 부르지 않고 400으로 거절한다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    // 형식 오류의 요청도 주소의 한도에 들어간다. 여기서는 형식만 보려고 한도를 넉넉히 둔다.
    const instance = await app({ MANDU_ENROLL_RATE_LIMIT_PER_MINUTE: '100' }, enrollDb(sent));
    const good = body();
    expect((await instance.inject(enroll(good, {}, '10.1.1.1', `/worker/v1/enrollments?code=${good.code}`))).statusCode).toBe(400);
    for (const payload of [
      { ...good, accountId: AGENT_PUBLIC_ID },
      { ...good, account: 'claude' },
      { ...good, name: 'dev9' },
      { ...good, token: newAgentToken() },
      { ...good, code: good.code.slice(0, -1) },
      { ...good, code: newAgentToken() },
      { ...good, tokenHash: createHash('sha256').update('x').digest('hex') },
      { ...good, tokenHash: newAgentToken() },
      { ...good, host: 'a\nb' },
      { ...good, host: 'h'.repeat(101) },
      { ...good, clientVersion: '1.0 beta' },
      { code: good.code },
      {},
    ]) {
      const response = await instance.inject(enroll(payload));
      expect(response.statusCode, JSON.stringify(Object.keys(payload))).toBe(400);
    }
    expect(sent).toEqual([]);
  });

  it('같은 주소의 요청은 분당 10회까지다. 넘으면 기다릴 시간과 함께 429이고 다른 주소는 걸리지 않는다', async () => {
    const instance = await app({}, enrollDb([], 'none'));
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) statuses.push((await instance.inject(enroll(body(), {}, '10.2.2.2'))).statusCode);
    expect(statuses).toEqual([...Array.from({ length: 10 }, () => 401), 429]);
    const limited = await instance.inject(enroll(body(), {}, '10.2.2.2'));
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(parseMessage(limited.json())).toMatchObject({ kind: 'error', code: 'rate_limited' });
    expect((await instance.inject(enroll(body(), {}, '10.2.2.3'))).statusCode).toBe(401);
    // 등록 경로의 한도는 다른 경로와 따로 센다. 같은 주소의 다른 요청은 전역 한도만 받는다.
    expect((await instance.inject({ method: 'GET', url: '/healthz', remoteAddress: '10.2.2.2' })).statusCode).toBe(200);
  });

  it('코드, 토큰과 그 지문은 성공, 거절, 형식 오류, 요청 수 초과의 어느 기록에도 남지 않고, 붙은 계정과 서버의 공개 id가 남는다', async () => {
    const lines: string[] = [];
    const [code, token, wrong] = [newEnrollmentCode(), newAgentToken(), newEnrollmentCode()];
    const ok = await app({ MANDU_LOG_LEVEL: 'info', MANDU_ENROLL_RATE_LIMIT_PER_MINUTE: '3' }, enrollDb([]), { lines });
    expect((await ok.inject(enroll(body(code, token)))).statusCode).toBe(201);
    expect((await ok.inject(enroll(body(code, token), {}, '10.1.1.1', `/worker/v1/enrollments?code=${code}`))).statusCode).toBe(400);
    expect((await ok.inject(enroll({ ...body(code, token), token }))).statusCode).toBe(400);
    expect((await ok.inject(enroll(body(code, token)))).statusCode).toBe(429);
    const none = await app({ MANDU_LOG_LEVEL: 'info' }, enrollDb([], 'none'), { lines });
    expect((await none.inject(enroll(body(wrong, token)))).statusCode).toBe(401);
    const failing = await app({ MANDU_LOG_LEVEL: 'info' }, fakePool((text) => { if (text.includes('redeem')) throw new Error('db failed'); return undefined; }), { lines });
    expect((await failing.inject(enroll(body(code, token)))).statusCode).toBe(500);

    const all = lines.join('');
    expect(all).toContain('device enrolled');
    expect(all).toContain('request failed');
    for (const secret of [code, wrong, token, code.slice(10), wrong.slice(10), token.slice(10), 'mandu_enr_', 'mandu_agt_']) expect(all, secret).not.toContain(secret);
    for (const value of [code, wrong, token]) {
      const hash = createHash('sha256').update(value).digest();
      for (const text of [hash.toString('hex'), hash.toString('base64'), hash.toString('base64url')]) expect(all).not.toContain(text);
    }
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.filter((line) => line.security === 'enrolled').map((line) => [line.user, line.device, line.via])).toEqual([[AGENT_PUBLIC_ID, DEVICE_PUBLIC_ID, 'enrollment-code']]);
    expect(parsed.filter((line) => line.security === 'denied').map((line) => line.reason)).toEqual(['rate_limited', 'unauthenticated']);
  });
});

describe('워커 주소의 경로 목록과 출처 확인의 예외', () => {
  // 워커 주소에 있는 경로의 전부. 경로를 더하거나 빼면 이 목록과 docs/09의 표를 함께 고친다.
  const WORKER_ROUTES = [
    'GET /worker/v1/device',
    'GET /worker/v1/documents/{document}',
    'GET /worker/v1/me',
    'GET /worker/v1/projects',
    'GET /worker/v1/projects/{project}/documents',
    'GET /worker/v1/projects/{project}/members',
    'GET /worker/v1/projects/{project}/tasks',
    'GET /worker/v1/tasks/{task}',
    'GET /worker/v1/tasks/{task}/inspections',
    'GET /worker/v1/waiting',
    'PATCH /worker/v1/documents/{document}',
    'PATCH /worker/v1/tasks/{task}',
    'POST /worker/v1/active-work',
    'POST /worker/v1/agent-signals',
    'POST /worker/v1/change-requests/{request}/approve',
    'POST /worker/v1/change-requests/{request}/cancel',
    'POST /worker/v1/common-rules/requests',
    'POST /worker/v1/decision-requests/{decision}/explain',
    'POST /worker/v1/decision-requests/{decision}/withdraw',
    'POST /worker/v1/device/token',
    'POST /worker/v1/document-requests/{request}/withdraw',
    'POST /worker/v1/documents/{document}/requests',
    'POST /worker/v1/enrollments',
    'POST /worker/v1/projects/{project}/document-requests',
    'POST /worker/v1/projects/{project}/documents',
    'POST /worker/v1/projects/{project}/personas',
    'POST /worker/v1/projects/{project}/tasks',
    'POST /worker/v1/tasks/{task}/agent-decisions',
    'POST /worker/v1/tasks/{task}/change-requests',
    'POST /worker/v1/tasks/{task}/decision-requests',
    'POST /worker/v1/tasks/{task}/files',
    'POST /worker/v1/tasks/{task}/progress',
    'POST /worker/v1/tasks/{task}/pulls',
  ];

  async function routes(): Promise<string[]> {
    const instance = await app({ MANDU_API_DOCS: '1', MANDU_FILES_DIR: mkdtempSync(join(tmpdir(), 'mandu-routes-')) });
    await instance.ready();
    const paths = (instance as unknown as { swagger(): { paths: Record<string, Record<string, unknown>> } }).swagger().paths;
    return Object.entries(paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`)).sort();
  }

  it('워커 주소의 경로는 정해 둔 목록과 같다. 등록 코드를 만들거나 서버를 끊는 경로는 워커 주소에 없다', async () => {
    const all = await routes();
    expect(all.filter((route) => route.includes('/worker/'))).toEqual(WORKER_ROUTES);
    // 코드를 만드는 경로, 취소, 서버 끊기는 사람의 세션으로 부르는 /api/v1에만 있다.
    expect(all.filter((route) => /agents|enrollments|devices/.test(route))).toEqual([
      'GET /api/v1/agents',
      'POST /api/v1/agents/{agent}/enrollments',
      'POST /api/v1/devices/{device}/disconnect',
      'POST /api/v1/enrollments/{enrollment}/cancel',
      'POST /worker/v1/enrollments',
    ]);
    // 결정 요청에 답하는 경로는 사람의 세션으로 부르는 /api/v1에만 있다.
    expect(all.filter((route) => /answer|clarify/.test(route))).toEqual(['POST /api/v1/decision-requests/{decision}/answer', 'POST /api/v1/decision-requests/{decision}/clarify']);
  });

  it('출처 확인의 예외를 얻는 것은 토큰 범위와 등록 범위의 경로뿐이다. 그 밖의 모든 쓰기 경로는 Origin 없이 보내면 403이다', async () => {
    const all = await routes();
    const instance = await app({ MANDU_FILES_DIR: mkdtempSync(join(tmpdir(), 'mandu-routes-')) });
    const uuid = '99999999-9999-4999-8999-999999999999';
    const writes = all.filter((route) => !route.startsWith('GET '));
    expect(writes.length).toBeGreaterThan(20);
    const exempt: string[] = [];
    for (const route of writes) {
      const [method, path] = route.split(' ') as ['POST' | 'PATCH', string];
      const url = path.replace(/\{[a-z]+\}/g, uuid);
      const response = await instance.inject({ method, url, headers: { cookie: SESSION_COOKIE, 'content-type': 'application/json' }, payload: createBody });
      if (response.statusCode !== 403) exempt.push(route);
    }
    expect(exempt).toEqual(WORKER_ROUTES.filter((route) => !route.startsWith('GET ')));
  });
});

describe('책임지는 사람이 서버를 붙이고 끊는 경로', () => {
  const origin = { origin: 'https://mandu.example', 'content-type': 'application/json' };
  const ENROLLMENT = { id: '88888888-8888-4888-8888-888888888888', deviceName: 'dev3', expiresAt: '2026-12-25T00:10:00.000Z' };
  const empty = { update: { operationId: OPERATION, expectedVersion: 0 }, params: {} };

  it('로그인하지 않았으면 401이고, AI 팀원의 세션으로는 DB 함수를 부르기 전에 고정된 사유로 거절한다', async () => {
    const instance = await app();
    const posts: Array<[string, object]> = [
      [`/api/v1/agents/${AGENT_PUBLIC_ID}/enrollments`, { ...empty, params: { name: 'dev3' } }],
      [`/api/v1/enrollments/${ENROLLMENT.id}/cancel`, empty],
      [`/api/v1/devices/${DEVICE_PUBLIC_ID}/disconnect`, empty],
    ];
    expect((await instance.inject({ method: 'GET', url: '/api/v1/agents' })).statusCode).toBe(401);
    for (const [url, payload] of posts) {
      expect((await instance.inject({ method: 'POST', url, headers: origin, payload })).statusCode, url).toBe(401);
      // 토큰으로는 인증되지 않는다. 기기 토큰으로 서버를 늘릴 수 없다.
      expect((await instance.inject({ method: 'POST', url, headers: { ...origin, ...bearer(newAgentToken()) }, payload })).statusCode, url).toBe(401);
    }

    const seen: string[] = [];
    const query = async (text: string) => {
      seen.push(text);
      return { rows: text.includes('mandu.find_session') ? [{ user_id: '9', public_id: AGENT_PUBLIC_ID, display_name: '시험 AI', is_install_admin: false, can_create_projects: false, kind: 'agent' }] : [] };
    };
    const agentSession = await app({}, { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool);
    for (const [url, payload] of posts) {
      const response = await agentSession.inject({ method: 'POST', url, headers: { ...origin, cookie: SESSION_COOKIE }, payload });
      expect(response.statusCode, url).toBe(400);
      expect(response.json().message).toBe('session.read_only');
    }
    expect(seen.every((text) => text.includes('mandu.find_session'))).toBe(true);
  });

  it('코드의 원문은 응답에만 한 번 싣고, DB에는 지문만 넘기며 요청 번호 기록에도 남기지 않는다', async () => {
    const sent: Array<[string, readonly unknown[]]> = [];
    const db = fakePool((text, params) => {
      sent.push([text, params]);
      return text.includes('mandu.create_agent_enrollment') ? [{ enrollment: ENROLLMENT }] : undefined;
    });
    const response = await (await app({}, db)).inject({
      method: 'POST',
      url: `/api/v1/agents/${AGENT_PUBLIC_ID}/enrollments`,
      headers: { ...origin, cookie: SESSION_COOKIE },
      payload: { ...empty, params: { name: 'dev3' } },
    });
    expect(response.statusCode).toBe(201);
    const { enrollment } = response.json() as { enrollment: { code: string } & typeof ENROLLMENT };
    expect(enrollment.code).toMatch(/^mandu_enr_[A-Za-z0-9_-]{43}$/);
    expect(enrollment).toEqual({ ...ENROLLMENT, code: enrollment.code });

    const created = sent.find(([text]) => text.includes('mandu.create_agent_enrollment'))!;
    expect(created[1].slice(0, 3)).toEqual([AGENT_PUBLIC_ID, null, 'dev3']);
    expect((created[1][3] as Buffer).equals(createHash('sha256').update(enrollment.code).digest())).toBe(true);
    const stored = sent.find(([text]) => text.includes('insert into mandu.operations'))!;
    expect(stored).toBeDefined();
    expect(JSON.parse(stored[1][4] as string)).toEqual({ status: 201, body: { enrollment: ENROLLMENT } });
    expect(JSON.stringify(sent)).not.toContain(enrollment.code);
    expect(JSON.stringify(sent)).not.toContain('mandu_enr_');
  });

  it('붙일 계정이나 책임지는 사람을 본문으로 받지 않고, 이름과 다시 붙일 서버 가운데 하나만 받는다', async () => {
    const seen: string[] = [];
    const instance = await app({}, fakePool(() => undefined, seen));
    const send = (params: object) =>
      instance.inject({ method: 'POST', url: `/api/v1/agents/${AGENT_PUBLIC_ID}/enrollments`, headers: { ...origin, cookie: SESSION_COOKIE }, payload: { ...empty, params } });
    for (const params of [{ name: 'dev3', accountId: AGENT_PUBLIC_ID }, { name: 'dev3', managedBy: AGENT_PUBLIC_ID }, { name: 'dev3', code: newEnrollmentCode() }, { name: 'dev3', deviceId: DEVICE_PUBLIC_ID }, {}, { deviceId: 'dev3' }, { name: '' }]) {
      expect((await send(params)).statusCode, JSON.stringify(params)).toBe(400);
    }
    expect(seen.some((text) => text.includes('create_agent_enrollment'))).toBe(false);
    // 주소의 AI가 UUID가 아니면 경로에서 거절한다.
    expect((await instance.inject({ method: 'POST', url: '/api/v1/agents/claude/enrollments', headers: { ...origin, cookie: SESSION_COOKIE }, payload: { ...empty, params: { name: 'dev3' } } })).statusCode).toBe(400);
  });

  it('DB가 거절하면 없는 대상과 같은 403이나 고정된 사유의 400으로 답한다', async () => {
    const db = fakePool((text) => {
      if (text.includes('mandu.create_agent_enrollment')) throw dbError('MD400', 'agent.device_limit');
      if (text.includes('mandu.disconnect_agent_device')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    });
    const instance = await app({}, db);
    const limited = await instance.inject({ method: 'POST', url: `/api/v1/agents/${AGENT_PUBLIC_ID}/enrollments`, headers: { ...origin, cookie: SESSION_COOKIE }, payload: { ...empty, params: { name: 'dev6' } } });
    expect(limited.statusCode).toBe(400);
    expect(limited.json().message).toBe('agent.device_limit');
    expect((await instance.inject({ method: 'POST', url: `/api/v1/devices/${DEVICE_PUBLIC_ID}/disconnect`, headers: { ...origin, cookie: SESSION_COOKIE }, payload: empty })).statusCode).toBe(403);
  });
});

describe('묶은 mandu 명령을 내려 주는 경로', () => {
  it('폴더를 정했으면 두 파일을 로그인 없이 주고, 그 밖의 이름은 주지 않는다. 정하지 않았으면 없는 경로다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mandu-cli-'));
    writeFileSync(join(dir, 'mandu.mjs'), '#!/usr/bin/env node\nconsole.log("mandu");\n');
    writeFileSync(join(dir, 'mandu.mjs.sha256'), `${'a'.repeat(64)}  mandu.mjs\n`);
    writeFileSync(join(dir, 'secret.txt'), 'not served');
    const instance = await app({ MANDU_CLI_DIR: dir });
    const file = await instance.inject({ method: 'GET', url: '/cli/mandu.mjs' });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.body).toContain('console.log("mandu")');
    const sum = await instance.inject({ method: 'GET', url: '/cli/mandu.mjs.sha256' });
    expect(sum.statusCode).toBe(200);
    expect(sum.body).toBe(`${'a'.repeat(64)}  mandu.mjs\n`);
    for (const url of ['/cli/secret.txt', '/cli/', '/cli', '/cli/..%2fsecret.txt', '/cli/mandu.mjs.map']) {
      expect((await instance.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
    expect((await (await app()).inject({ method: 'GET', url: '/cli/mandu.mjs' })).statusCode).toBe(404);
  });

  it('두 파일이 없는 폴더나 상대 경로를 주면 시작하지 않는다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mandu-cli-'));
    expect(() => loadConfig({ ...env, MANDU_CLI_DIR: dir })).toThrow(/MANDU_CLI_DIR/);
    expect(() => loadConfig({ ...env, MANDU_CLI_DIR: 'cli' })).toThrow(/MANDU_CLI_DIR/);
  });
});
