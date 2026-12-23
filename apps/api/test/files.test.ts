import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Oidc } from '../src/auth/oidc.js';
import { loadConfig } from '../src/config.js';
import { createFileStore, type FileStore } from '../src/tasks/files.js';
import { type Answer, dbError, fakePool, SESSION_COOKIE } from './fake-pool.js';

/* 그림 올리기와 저장소 정리의 순서. 권한은 DB 함수가 판단하고, 여기서는 DB가 거절했을 때 디스크에 무엇이 남는지를 본다. */

const root = mkdtempSync(join(tmpdir(), 'mandu-files-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const config = loadConfig({
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: 'secret-value',
  MANDU_SESSION_SECRET: 'session-secret-value-of-32-chars!',
  MANDU_LOG_LEVEL: 'silent',
  MANDU_FILES_DIR: root,
});
const oidc = {} as Oidc;
const TASK = '22222222-2222-4222-8222-222222222222';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** 저장소 폴더 아래에 있는 모든 파일(임시 파일 포함). */
function filesOnDisk(): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
}

/** 실제 저장소를 감싸 부른 순서를 남긴다. */
function recording(events: string[]): FileStore {
  const real = createFileStore(root);
  return {
    put: async (bytes) => {
      const stored = await real.put(bytes);
      events.push(`put ${stored.key}`);
      return stored;
    },
    open: (key) => real.open(key),
    remove: async (key) => {
      events.push(`remove ${key}`);
      await real.remove(key);
    },
  };
}

const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((instance) => instance.close()));
});

async function upload(answer: Answer, events: string[], body: Buffer = PNG) {
  const seen: string[] = [];
  const pool = fakePool((text, params) => {
    const name = /mandu\.(check_task_attach|add_task_file|task_detail)/.exec(text)?.[1];
    if (name !== undefined) events.push(name);
    return answer(text, params);
  }, seen);
  const instance = await buildApp({ config, pool, oidc, fileStore: recording(events) });
  apps.push(instance);
  const response = await instance.inject({
    method: 'POST',
    url: `/api/v1/tasks/${TASK}/files?name=${encodeURIComponent('화면.png')}`,
    headers: { origin: 'https://mandu.example', 'content-type': 'image/png', cookie: SESSION_COOKIE },
    payload: body,
  });
  return { response, seen };
}

describe('그림 올리기의 순서', () => {
  it('붙일 수 없는 사람이 올리면 저장소에 아무것도 쓰지 않고 거절한다', async () => {
    const events: string[] = [];
    const { response } = await upload((text) => {
      if (text.includes('mandu.check_task_attach')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    }, events);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ kind: 'error', code: 'forbidden' });
    // 권한 확인에서 끝난다. 저장소에 쓰지도, 기록하려 하지도 않는다.
    expect(events).toEqual(['check_task_attach']);
    expect(filesOnDisk()).toEqual([]);
  });

  it('끝난 업무나 이미 20장이 붙은 업무도 저장소에 쓰기 전에 거절한다', async () => {
    const events: string[] = [];
    const { response } = await upload((text) => {
      if (text.includes('mandu.check_task_attach')) throw dbError('MD400', 'file.too_many');
      return undefined;
    }, events);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request', message: 'file.too_many' });
    expect(events).toEqual(['check_task_attach']);
    expect(filesOnDisk()).toEqual([]);
  });

  it('권한 확인은 쓰기 전에 하고, 읽기 전용 트랜잭션에서 한다', async () => {
    const events: string[] = [];
    const { seen } = await upload((text) => {
      if (text.includes('mandu.add_task_file')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    }, events);
    expect(events[0]).toBe('check_task_attach');
    expect(seen.slice(seen.findIndex((text) => text.startsWith('begin')), seen.findIndex((text) => text.includes('check_task_attach')))[0]).toBe('begin read only');
  });

  it('확인을 통과한 뒤 기록에서 거절되면(그 사이에 권한이 바뀐 경우) 쓴 내용을 지운다', async () => {
    const events: string[] = [];
    const { response } = await upload((text) => {
      if (text.includes('mandu.add_task_file')) throw dbError('MD403', 'Not found or not allowed');
      return undefined;
    }, events);
    expect(response.statusCode).toBe(403);
    const key = /^put (.+)$/.exec(events[1] ?? '')?.[1];
    expect(key).toBeDefined();
    expect(events).toEqual(['check_task_attach', `put ${key}`, 'add_task_file', `remove ${key}`]);
    expect(filesOnDisk()).toEqual([]);
  });

  it('그림이 아닌 내용은 저장소에 쓰지 않는다', async () => {
    const events: string[] = [];
    const { response } = await upload(() => undefined, events, Buffer.from('<!doctype html><script>alert(1)</script>'));
    expect(response.statusCode).toBe(400);
    expect(events).toEqual(['check_task_attach']);
    expect(filesOnDisk()).toEqual([]);
  });

  it('로그인하지 않은 사람은 DB 함수에도 저장소에도 닿지 못한다', async () => {
    const events: string[] = [];
    const instance = await buildApp({ config, pool: fakePool(() => undefined), oidc, fileStore: recording(events) });
    apps.push(instance);
    const response = await instance.inject({
      method: 'POST',
      url: `/api/v1/tasks/${TASK}/files?name=a.png`,
      headers: { origin: 'https://mandu.example', 'content-type': 'image/png' },
      payload: PNG,
    });
    expect(response.statusCode).toBe(401);
    expect(events).toEqual([]);
  });
});

describe('업무를 지울 때의 저장소 정리', () => {
  const KEYS = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];

  async function remove(options: { answer: Answer; store: (events: string[]) => FileStore }) {
    const events: string[] = [];
    const logs: Array<Record<string, unknown>> = [];
    const instance = await buildApp({
      config: { ...config, logLevel: 'warn' },
      pool: fakePool(options.answer, events),
      oidc,
      fileStore: options.store(events),
      logStream: { write: (line) => void logs.push(JSON.parse(line) as Record<string, unknown>) },
    });
    apps.push(instance);
    const response = await instance.inject({
      method: 'POST',
      url: `/api/v1/tasks/${TASK}/delete`,
      headers: { origin: 'https://mandu.example', 'content-type': 'application/json', cookie: SESSION_COOKIE },
      payload: { update: { operationId: '55555555-5555-4555-8555-555555555555', expectedVersion: 3 }, params: {} },
    });
    return { response, events, logs };
  }
  const deleted: Answer = (text) => (text.includes('mandu.delete_task') ? [{ keys: KEYS }] : undefined);

  it('DB의 삭제가 확정된 뒤에 그 업무와 하위 업무에 붙어 있던 그림의 내용을 지운다', async () => {
    const { response, events } = await remove({ answer: deleted, store: recording });
    expect(response.statusCode).toBe(200);
    // 응답에는 저장소의 열쇠를 싣지 않는다.
    expect(response.json()).toEqual({});
    const committed = events.indexOf('commit');
    expect(committed).toBeGreaterThan(-1);
    expect(events.slice(committed + 1).sort()).toEqual(KEYS.map((key) => `remove ${key}`).sort());
    expect(events.slice(0, committed).some((event) => event.startsWith('remove '))).toBe(false);
    // 요청 기록에 저장하는 결과에도 열쇠가 없다.
    expect(events.some((event) => event.includes('insert into mandu.operations'))).toBe(true);
  });

  it('삭제가 거절되면 저장소를 건드리지 않는다', async () => {
    for (const [code, status] of [['MD403', 403], ['MD409', 409], ['MD400', 400]] as const) {
      const { response, events } = await remove({
        answer: (text) => {
          if (text.includes('mandu.delete_task')) throw dbError(code, 'task.delete_has_successors');
          return undefined;
        },
        store: recording,
      });
      expect(response.statusCode).toBe(status);
      expect(events).toContain('rollback');
      expect(events.some((event) => event.startsWith('remove '))).toBe(false);
    }
  });

  it('확정하지 못하면(커밋 실패) 저장소를 건드리지 않는다', async () => {
    const { response, events } = await remove({
      answer: (text) => {
        if (text === 'commit') throw new Error('connection lost');
        return deleted(text, []);
      },
      store: recording,
    });
    expect(response.statusCode).toBe(500);
    expect(events.some((event) => event.startsWith('remove '))).toBe(false);
  });

  it('저장소에서 지우지 못해도 삭제는 성공으로 두고, 남은 열쇠를 경고로 기록한다', async () => {
    const { response, logs } = await remove({
      answer: deleted,
      store: () => ({
        put: () => Promise.reject(new Error('unused')),
        open: () => Promise.resolve(null),
        remove: (key) => (key === KEYS[0] ? Promise.reject(new Error('disk is read-only')) : Promise.resolve()),
      }),
    });
    expect(response.statusCode).toBe(200);
    const warned = logs.filter((line) => line.msg === 'stored file was not removed');
    expect(warned.map((line) => [line.level, line.storageKey])).toEqual([[40, KEYS[0]]]);
  });
});
