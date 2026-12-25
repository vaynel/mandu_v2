import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createClient, ManduApiError, type ManduClient } from '../src/client.js';
import { readToken } from '../src/config.js';
import { acquireLock, explainRotateFailure, LOCK_STALE_MS, rotateIfDue, ROTATE_WITHIN_MS, scheduleRotation } from '../src/rotate.js';

/* 토큰의 자동 교체. 서버 없이 확인하는 것: 언제 교체하는지, 무엇을 보내는지, 어느 순간에 실패해도 토큰 파일이 전과 같은지,
   여러 프로세스가 겹칠 때 하나만 하는지. 실제 서버와의 한 바퀴는 tests/acceptance/agent-devices.spec.ts와 mcp.spec.ts가 확인한다. */

const OLD = `mandu_agt_${'O'.repeat(43)}`;
const NEW = `mandu_agt_${'N'.repeat(43)}`;
const NOW = Date.parse('2026-12-25T00:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function setup(token = OLD) {
  const dir = mkdtempSync(join(tmpdir(), 'mandu-rotate-test-'));
  const tokenFile = join(dir, 'agent.token');
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  return { dir, tokenFile, config: { origin: 'https://mandu.example', tokenFile } };
}

interface Call {
  method: string;
  path: string;
  params?: Record<string, unknown>;
}

/** 만료만 답하는 가짜 클라이언트. write는 onWrite가 정한 대로 답한다. */
function fakeClient(expiresAt: string, onWrite: (params: Record<string, unknown>) => unknown = () => ({ token: { expiresAt: iso(NOW + 30 * DAY) } })): { client: ManduClient; calls: Call[] } {
  const calls: Call[] = [];
  const client: ManduClient = {
    get: async (path) => {
      calls.push({ method: 'GET', path });
      return { device: { id: 'd', name: 'dev3', tokenExpiresAt: expiresAt } };
    },
    write: async (method, path, _version, params) => {
      calls.push({ method, path, params });
      return onWrite(params);
    },
    upload: async () => {
      throw new Error('쓰지 않음');
    },
  };
  return { client, calls };
}

const options = { now: () => NOW, newToken: () => NEW };

describe('교체할 때', () => {
  it('만료가 10일보다 많이 남았으면 아무것도 보내지 않고 파일과 잠금을 건드리지 않는다', async () => {
    const { dir, tokenFile, config } = setup();
    const { client, calls } = fakeClient(iso(NOW + ROTATE_WITHIN_MS + 60_000));
    expect(await rotateIfDue(config, client, options)).toEqual({ state: 'fresh' });
    expect(calls).toEqual([{ method: 'GET', path: '/worker/v1/device' }]);
    expect(readFileSync(tokenFile, 'utf8')).toBe(`${OLD}\n`);
    expect(readdirSync(dir)).toEqual(['agent.token']);
  });

  it('10일 안이면 다음 토큰의 지문만 보내고, 서버가 받아 준 뒤에 본인만 읽는 파일로 바꾼다. 잠금과 임시 파일은 남지 않는다', async () => {
    const { dir, tokenFile, config } = setup();
    const { client, calls } = fakeClient(iso(NOW + ROTATE_WITHIN_MS - 60_000), () => {
      // 서버가 답하기 전에는 토큰 파일이 옛 토큰 그대로다. 요청은 옛 토큰으로 인증된다.
      expect(readFileSync(tokenFile, 'utf8')).toBe(`${OLD}\n`);
      expect(existsSync(`${tokenFile}.lock`)).toBe(true);
      return { token: { expiresAt: iso(NOW + 30 * DAY) } };
    });
    expect(await rotateIfDue(config, client, options)).toEqual({ state: 'rotated', expiresAt: iso(NOW + 30 * DAY) });
    expect(calls[1]).toEqual({ method: 'POST', path: '/worker/v1/device/token', params: { tokenHash: createHash('sha256').update(NEW).digest('base64url') } });
    expect(JSON.stringify(calls)).not.toContain('mandu_agt_');
    expect(await readToken(tokenFile)).toBe(NEW);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['agent.token']);
  });

  it('이미 끝난 만료(지난 때)도 교체를 시도한다. 읽을 수 없는 만료는 교체하지 않고 실패로 알린다', async () => {
    const a = setup();
    expect((await rotateIfDue(a.config, fakeClient(iso(NOW - DAY)).client, options)).state).toBe('rotated');
    const b = setup();
    await expect(rotateIfDue(b.config, fakeClient('곧').client, options)).rejects.toBeInstanceOf(ManduApiError);
    expect(readFileSync(b.tokenFile, 'utf8')).toBe(`${OLD}\n`);
  });
});

describe('실패했을 때', () => {
  it('서버가 거절하거나 닿지 못하거나 모르는 모양으로 답하면 토큰 파일은 전과 같고 임시 파일과 잠금이 남지 않는다', async () => {
    for (const failure of [new ManduApiError(401, 'unauthenticated'), new ManduApiError(0, 'unreachable', null, null, true), new ManduApiError(400, 'invalid_request', 'agent.token_limit'), null]) {
      const { dir, tokenFile, config } = setup();
      const { client } = fakeClient(iso(NOW + DAY), () => {
        if (failure !== null) throw failure;
        return { ok: true };
      });
      await expect(rotateIfDue(config, client, options)).rejects.toBeInstanceOf(ManduApiError);
      expect(readFileSync(tokenFile, 'utf8')).toBe(`${OLD}\n`);
      expect(readdirSync(dir)).toEqual(['agent.token']);
    }
  });

  it('응답을 잃으면 같은 요청 번호와 같은 지문으로 한 번 다시 보내고, 두 번째 답으로 파일을 바꾼다', async () => {
    const { tokenFile, config } = setup();
    const bodies: string[] = [];
    const client = createClient(config, {
      fetch: (async (input: unknown, init?: RequestInit) => {
        if (String(input).endsWith('/worker/v1/device')) return Response.json({ device: { id: 'd', name: 'dev3', tokenExpiresAt: iso(NOW + DAY) } });
        bodies.push(String(init?.body));
        // 첫 요청은 서버가 처리했지만 응답이 오지 않은 것으로 친다.
        if (bodies.length === 1) throw new TypeError('fetch failed');
        expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${OLD}`);
        return Response.json({ token: { expiresAt: iso(NOW + 30 * DAY) } }, { status: 201 });
      }) as typeof fetch,
      retryDelayMs: 0,
    });
    expect((await rotateIfDue(config, client, options)).state).toBe('rotated');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(bodies[0]).not.toContain('mandu_agt_');
    expect(await readToken(tokenFile)).toBe(NEW);
  });

  it('안내에는 종류만 적는다. 서버의 글, 경로, 토큰은 싣지 않는다', () => {
    expect(explainRotateFailure(new ManduApiError(401, 'unauthenticated'))).toContain('(unauthenticated)');
    expect(explainRotateFailure(Object.assign(new Error(`EACCES: /home/x/${OLD}`), { code: 'EACCES' }))).toBe('토큰을 미리 바꾸지 못했습니다(EACCES). 지금 토큰은 그대로 씁니다. 다음 확인에서 다시 합니다.');
    expect(explainRotateFailure(new Error(`비밀 ${OLD}`))).not.toContain('mandu_agt_');
  });
});

describe('여러 프로세스', () => {
  it('잠금 파일이 있으면 물러나고 아무것도 보내지 않는다. 2분이 지난 잠금은 지우되 이번에는 물러난다', async () => {
    const { tokenFile, config } = setup();
    writeFileSync(`${tokenFile}.lock`, 'other\n');
    // 잠금의 나이는 실제 시계로 잰다.
    const { client, calls } = fakeClient(iso(Date.now() + DAY));
    expect(await rotateIfDue(config, client, { newToken: () => NEW })).toEqual({ state: 'busy' });
    expect(existsSync(`${tokenFile}.lock`)).toBe(true);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);

    const old = new Date(Date.now() - LOCK_STALE_MS - 5_000);
    utimesSync(`${tokenFile}.lock`, old, old);
    expect(await rotateIfDue(config, fakeClient(iso(Date.now() + DAY)).client, { newToken: () => NEW })).toEqual({ state: 'busy' });
    expect(existsSync(`${tokenFile}.lock`)).toBe(false);
    expect(readFileSync(tokenFile, 'utf8')).toBe(`${OLD}\n`);
    // 다음 확인에서는 잠금을 얻어 교체한다.
    expect((await rotateIfDue(config, fakeClient(iso(Date.now() + DAY)).client, { newToken: () => NEW })).state).toBe('rotated');
  });

  it('잠그는 사이 다른 프로세스가 파일을 바꿨으면 그 토큰을 그대로 두고 그만둔다', async () => {
    const { tokenFile, config } = setup();
    const other = `mandu_agt_${'X'.repeat(43)}`;
    let reads = 0;
    const { client, calls } = fakeClient(iso(NOW + DAY));
    const outcome = await rotateIfDue(config, client, {
      ...options,
      readToken: async (path) => {
        reads += 1;
        // 첫 읽기 뒤, 잠그기 전에 다른 프로세스가 교체를 마친 것으로 친다.
        if (reads === 2) writeFileSync(tokenFile, `${other}\n`, { mode: 0o600 });
        return readToken(path);
      },
    });
    expect(outcome).toEqual({ state: 'changed' });
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(await readToken(tokenFile)).toBe(other);
    expect(existsSync(`${tokenFile}.lock`)).toBe(false);
  });

  it('답을 기다리는 사이 파일이 바뀌었으면(그사이의 다시 붙이기) 덮어쓰지 않고 임시 파일을 지운다', async () => {
    const { dir, tokenFile, config } = setup();
    const other = `mandu_agt_${'X'.repeat(43)}`;
    const { client } = fakeClient(iso(NOW + DAY), () => {
      writeFileSync(tokenFile, `${other}\n`, { mode: 0o600 });
      return { token: { expiresAt: iso(NOW + 30 * DAY) } };
    });
    expect(await rotateIfDue(config, client, options)).toEqual({ state: 'changed' });
    expect(await readToken(tokenFile)).toBe(other);
    expect(readdirSync(dir)).toEqual(['agent.token']);
  });

  it('동시에 시작한 두 교체는 하나만 서버에 보낸다', async () => {
    const { tokenFile, config } = setup();
    let posts = 0;
    const slow = () =>
      fakeClient(iso(NOW + DAY), async () => {
        posts += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { token: { expiresAt: iso(NOW + 30 * DAY) } };
      }).client;
    const tokens = [`mandu_agt_${'1'.repeat(43)}`, `mandu_agt_${'2'.repeat(43)}`];
    const outcomes = await Promise.all(tokens.map((token) => rotateIfDue(config, slow(), { now: () => NOW, newToken: () => token })));
    expect(outcomes.map((outcome) => outcome.state).sort()).toEqual(['busy', 'rotated']);
    expect(posts).toBe(1);
    expect(tokens).toContain(await readToken(tokenFile));
  });

  it('잠금은 제 것일 때만 푼다', async () => {
    const { tokenFile } = setup();
    const lock = `${tokenFile}.lock`;
    const release = await acquireLock(lock);
    expect(release).not.toBeNull();
    expect(statSync(lock).mode & 0o777).toBe(0o600);
    expect(await acquireLock(lock)).toBeNull();
    // 낡았다고 보고 다른 프로세스가 새로 잡은 잠금은 지우지 않는다.
    writeFileSync(lock, 'someone-else\n');
    await release!();
    expect(existsSync(lock)).toBe(true);
  });
});

describe('하루에 한 번 확인', () => {
  it('실패해도 던지지 않고 종류만 알린다. 교체하면 한 줄로 알린다', async () => {
    const a = setup();
    const lines: string[] = [];
    const failing = fakeClient(iso(NOW + DAY), () => {
      throw new ManduApiError(403, 'forbidden');
    });
    const stopA = scheduleRotation(a.config, failing.client, (line) => lines.push(line), options);
    await expect.poll(() => lines.length).toBe(1);
    stopA();
    expect(lines[0]).toContain('(forbidden)');
    expect(readFileSync(a.tokenFile, 'utf8')).toBe(`${OLD}\n`);

    const b = setup();
    const stopB = scheduleRotation(b.config, fakeClient(iso(NOW + DAY)).client, (line) => lines.push(line), options);
    await expect.poll(() => lines.length).toBe(2);
    stopB();
    expect(lines[1]).toContain('새 토큰으로 바꿨습니다');
    expect(lines.join('\n')).not.toContain('mandu_agt_');
    expect(await readToken(b.tokenFile)).toBe(NEW);
  });
});
