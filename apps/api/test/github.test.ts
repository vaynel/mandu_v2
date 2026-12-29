import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { githubSettings, Repository } from '../src/github/client.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const approval = { project: randomUUID(), owner: randomUUID(), ownerId: '1', repository: 30, installation: 42, name: 'team/one' };
const settings = { appId: 10, key, approvals: [approval] };
const permissions = { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' };
const token = () => Response.json({ permissions, token: 'test-only' }, { status: 201 });
const head = 'a'.repeat(40);
const pull = { number: 1, state: 'open', merged: false, title: 'PR', head: { sha: head }, base: { repo: { id: 30, full_name: approval.name } } };
const noChecks = { total_count: 0, check_runs: [] };
afterEach(() => vi.restoreAllMocks());

it('설정과 키의 소유자 전용 파일만 열고 잘못된 설정과 경로는 오류에 담지 않는다', async () => {
  expect(await githubSettings(undefined)).toBeUndefined();
  const dir = mkdtempSync(join(tmpdir(), 'mandu-github-'));
  const file = join(dir, 'config.json');
  const keyFile = join(dir, 'key.pem');
  const write = (name: string) => writeFileSync(file, JSON.stringify({ appId: 10, keyFile, approvals: [{ ...approval, name }] }), { mode: 0o600 });
  writeFileSync(keyFile, key.export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 });
  write(approval.name);
  expect((await githubSettings(file))?.approvals).toEqual([approval]);
  await expect(githubSettings(file, dir)).rejects.toThrow(/^Invalid GitHub server configuration$/);
  symlinkSync(file, file + '.link');
  await expect(githubSettings(file + '.link')).rejects.toThrow();
  for (const name of ['https://invalid.test/x', 'team/..', 'team/one?token=private', 'team/a%2fb']) {
    write(name);
    await expect(githubSettings(file)).rejects.toThrow(/^Invalid GitHub server configuration$/);
  }
  write(approval.name);
  chmodSync(keyFile, 0o644);
  await expect(githubSettings(file)).rejects.toThrow();
  chmodSync(keyFile, 0o600);
  chmodSync(file, 0o644);
  await expect(githubSettings(file)).rejects.toThrow();
});

it('설치 토큰은 한 저장소 읽기로 한정하고 다른 위치로 이동하거나 권한이 늘면 거절한다', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(token())
    .mockResolvedValueOnce(Response.redirect('https://invalid.test'))
    .mockResolvedValueOnce(Response.json({ permissions: { ...permissions, checks: 'write' }, token: 'test-only' }, { status: 201 }));
  const repo = new Repository(settings, approval, send);
  await expect(repo.authorize()).rejects.toThrow();
  await expect(repo.authorize()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({ repository_ids: [30], permissions });
  expect(send.mock.calls.map(([path, init]) => [String(path), init?.method, init?.redirect])).toEqual([
    ['https://api.github.com/app/installations/42/access_tokens', 'POST', 'error'],
    ['https://api.github.com/repos/team/one', 'GET', 'error'],
    ['https://api.github.com/app/installations/42/access_tokens', 'POST', 'error'],
  ]);
});

it('크기 표시가 없는 큰 본문도 중단하고 시간 제한을 요청에 건다', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...pull, body: 'x'.repeat(2097152) }));
  await expect(new Repository(settings, approval, send).read({ token: 'test', epoch: 0 }, 1)).rejects.toThrow('verification');
  expect(timeout).toHaveBeenCalledWith(5000);
  expect(send.mock.calls[0]![1]!.signal).toBe(timeout.mock.results[0]!.value);
});

it('요청 제한 때 지정한 시각까지 멈추고 반복되면 더 오래 기다린다', async () => {
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '180' } }))
    .mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ id: 30, full_name: approval.name }));
  const repo = new Repository(settings, approval, send);
  await expect(repo.authorize()).rejects.toThrow();
  now += 179_000;
  await expect(repo.authorize()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  now += 1000;
  await expect(repo.authorize()).rejects.toThrow();
  now += 239_000;
  await expect(repo.authorize()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
  now += 1000;
  await expect(repo.authorize()).resolves.toMatchObject({ token: 'test-only' });
});

it('검사의 커밋이 다르거나 일부만 도착하면 통과로 표시하지 않고 새 커밋에는 이전 검사 조건을 보내지 않는다', async () => {
  const second = 'b'.repeat(40);
  const send = vi.fn<typeof fetch>();
  const ok = (data: object) => Response.json(data, { headers: { etag: '"tag"' } });
  const repo = new Repository(settings, approval, send);
  for (const checks of [{ total_count: 101, check_runs: [] }, { total_count: 1, check_runs: [{ head_sha: second }] }]) {
    send.mockResolvedValueOnce(ok(pull)).mockResolvedValueOnce(ok(checks));
    await expect(repo.read({ token: 'test', epoch: repo.epoch }, 1)).rejects.toThrow();
  }
  send.mockResolvedValueOnce(ok(pull)).mockResolvedValueOnce(ok(noChecks)).mockResolvedValueOnce(ok({ sha: head, state: 'failure', total_count: 1 }));
  const first = await repo.read({ token: 'test', epoch: repo.epoch }, 1);
  expect(first.result).toBe('failure');
  send.mockResolvedValueOnce(ok({ ...pull, head: { sha: second } })).mockResolvedValueOnce(ok(noChecks)).mockResolvedValueOnce(ok({ sha: second, total_count: 0 }));
  expect((await repo.read({ token: 'test', epoch: repo.epoch }, 1, first)).result).toBe('none');
  expect(send.mock.calls.slice(-3).map(([, init]) => new Headers(init?.headers).get('if-none-match'))).toEqual(['"tag"', null, null]);
});

it('시작할 때와 1분 간격으로 확인하고 서버를 닫으면 멈춘다', async () => {
  const { Github } = await import('../src/github/service.js');
  const { createPool } = await import('@mandu/db');
  const pool = createPool();
  const github = new Github({ ...settings, approvals: [] }, vi.fn<typeof fetch>());
  const poll = vi.spyOn(github, 'poll');
  vi.useFakeTimers();
  try {
    const stop = github.start(pool);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(poll).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(2);
    await stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await pool.end();
  }
});

it('업무 변경으로 요청을 중단해도 같은 설치의 다른 결과가 무효가 되지 않는다', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(token());
  const repo = new Repository(settings, approval, send);
  await expect(repo.authorize(async () => !send.mock.calls.length)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(repo.epoch).toBe(0);
});

it('같은 설치에서 나중에 온 제한이 먼저 받은 대기 시간을 줄이지 않는다', async () => {
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '1800' } }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  const repo = new Repository(settings, approval, send);
  const auth = { token: 'test', epoch: 0 };
  await Promise.allSettled([repo.read(auth, 1), repo.read(auth, 2)]);
  expect(send).toHaveBeenCalledTimes(2);
  now += 1799_000;
  await expect(repo.authorize()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});

it('쓰기 제한 응답은 같은 설치의 다음 쓰기만 늦추고 읽기 권한을 유지한다', async () => {
  const enabled = { ...approval, createPulls: true };
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(token())
    .mockResolvedValueOnce(Response.json({ id: 30, full_name: approval.name, default_branch: 'main' }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '60' } }))
    .mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ id: 30, full_name: approval.name, default_branch: 'main' }));
  const repo = new Repository(settings, enabled, send);
  await repo.authorize();
  await repo.authorize();
  expect(repo.verified).toBe(true);
  expect(send).toHaveBeenCalledTimes(5);
});

it('쓰기 토큰 응답이 다른 저장소를 포함하거나 권한이 넓으면 전송하기 전에 거절한다', async () => {
  const approved = { ...approval, createPulls: true };
  const identity = { id: 30, full_name: approval.name, default_branch: 'main' };
  const write = { pull_requests: 'write', metadata: 'read' };
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(Response.json({ id: 42, app_id: 10, permissions: write }));
  const repo = new Repository(settings, approved, send);
  const auth = await repo.authorize();
  const reserve = vi.fn(async () => true);
  for (const extra of [{ permissions: { ...write, contents: 'write' } }, { permissions }, { repositories: [] },
    { repositories: [identity, identity] }, { repositories: [{ ...identity, id: 31 }] }]) {
    send.mockResolvedValueOnce(Response.json({ permissions: write, repositories: [identity], token: 'fake', ...extra }, { status: 201 }));
    await expect(repo.createPull(auth.epoch, { head: 'topic', base: 'main', title: 'PR', body: '' }, reserve)).rejects.toThrow();
  }
  expect(reserve).not.toHaveBeenCalled();
  expect(send.mock.calls.every(([url]) => !String(url).endsWith('/pulls'))).toBe(true);
  expect(repo.proof).toBe(new Repository(settings, approval, send).proof);
});

it('기존 GitHub 설정과 명시적인 생성 허용만 읽고 문자열로 쓴 허용 값은 거절한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mandu-approval-'));
  const file = join(dir, 'github.json');
  const keyFile = join(dir, 'key.pem');
  writeFileSync(keyFile, key.export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 });
  const load = (createPulls: unknown) => {
    writeFileSync(file, JSON.stringify({ appId: 10, keyFile, approvals: [{ ...approval, createPulls }] }), { mode: 0o600 });
    return githubSettings(file);
  };
  expect((await load(undefined))?.approvals).toEqual([approval]);
  expect((await load(true))?.approvals).toEqual([{ ...approval, createPulls: true }]);
  await expect(load('false')).rejects.toThrow();
});
