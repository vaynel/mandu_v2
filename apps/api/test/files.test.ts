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
