import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { Pool, Transaction } from '@mandu/db';
import { afterEach, expect, it, vi } from 'vitest';
import { Github } from '../src/github/service.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const approval = { project: randomUUID(), owner: randomUUID(), ownerId: '1', repository: 20, installation: 10, name: 'team/example' };
const settings = { key, appId: 1, approvals: [approval] };
const permissions = { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' };
const repo = { id: 20, full_name: approval.name };
const minute = 60_000;

afterEach(() => vi.useRealTimers());

// DB의 대상 목록과 저장값은 재시작 뒤에도 남는다. 외부 응답은 호출마다 가상 시간 300ms가 걸린다.
function fixture(extra: number[] = []) {
  const rows = Array.from({ length: 300 }, (_, i) => ({ number: i + 1, link: randomUUID(), ended: i < 100 }));
  const approvals = [approval, ...extra.map((installation, i) => ({ ...approval, project: randomUUID(), installation, name: 'other/repo' + i }))];
  const saved = new Map<string, { head: string; checkedAt: string }>();
  let fingerprint = '';
  const query = async (sql: string, args: string[]) => {
    if (sql.includes('mandu.github_settings')) return { rows: [{ ok: true }] };
    if (sql.includes('mandu.scheduled_pulls')) {
      if (args[0] !== approval.project) return { rows: [rows[0]] };
      fingerprint = args[2]!;
      return { rows: args[3] ? rows.filter((item) => item.link === args[3]) : rows };
    }
    if (sql.includes('mandu.observe_current_pull')) {
      saved.set(args[3]!, { head: args[4]!, checkedAt: new Date().toISOString() });
      return { rows: [{ ok: true }] };
    }
    if (sql.includes('mandu.pull_creation')) return { rows: [{ info: null }] };
    if (sql.includes('mandu.github_links')) {
      const row = rows[Number(args[0]) - 1]!;
      const info = { ...approval, fingerprint, items: [{ ...row, ...saved.get(row.link) }] };
      return { rows: [{ info }] };
    }
    return { rows: [{ id: '1' }] };
  };
  const pool = { connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const tx = { query } as unknown as Transaction;
  const pulls: number[] = [];
  let active = 0;
  let peak = 0;
  const state = { prFailure: false, unavailable: false, revoked: false, head: 'a'.repeat(40), allOpen: false };
  const send: typeof fetch = async (input) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 300));
    active--;
    const path = new URL(String(input)).pathname;
    if (path.startsWith('/repos/other/')) return new Response(null, { status: 404 });
    if (path.startsWith('/app/') && !path.includes('/10/')) {
      await new Promise((resolve) => setTimeout(resolve, 4600));
      return new Response(null, { status: 503 });
    }
    if (state.unavailable) return new Response(null, { status: 503 });
    if (path.endsWith('/access_tokens')) return state.revoked ? new Response(null, { status: 401 })
      : Response.json({ token: 'test-only', permissions }, { status: 201 });
    if (path === '/repos/team/example') return Response.json(repo);
    if (path.endsWith('/check-runs')) return Response.json({ check_runs: [], total_count: 0 });
    if (path.endsWith('/status')) return Response.json({ sha: state.head, state: 'success', total_count: 1 });
    const number = Number(path.split('/').at(-1));
    pulls.push(number);
    if (state.prFailure) return new Response(null, { status: 503 });
    const closed = !state.allOpen && number > 100 && number <= 280;
    return Response.json({ base: { repo }, head: { sha: state.head }, number, state: closed ? 'closed' : 'open',
      merged: closed && number % 2 === 0, title: 'PR ' + number });
  };
  let github = new Github({ ...settings, approvals }, send);
  return { pool, rows, state, pulls, peak: () => peak, start: () => github.start(pool),
    restart() { github = new Github(settings, send); },
    async read(number: number) { return (await github.view(tx, String(number)))!.items[0]!; } };
}

it('지연된 PR 300건에서 열린 업무부터 확인하고 재시작하면 새 응답이 올 때까지 이전 결과를 숨긴다', async () => {
  vi.useFakeTimers();
  const f = fixture();
  let stop = f.start();
  await vi.advanceTimersByTimeAsync(35_000);
  expect(f.pulls).toHaveLength(300);
  expect(f.pulls.slice(0, 200).every((number) => number > 100)).toBe(true);
  expect(f.peak()).toBeLessThanOrEqual(10);
  const old = await f.read(300);
  expect(old.current?.head).toBe(f.state.head);
  f.pulls.length = 0;
  f.state.head = 'b'.repeat(40);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.pulls).toEqual(Array.from({ length: 20 }, (_, i) => 281 + i));
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  expect(Date.now() - Date.parse(old.checkedAt)).toBeLessThan(2 * minute);
  await vi.advanceTimersByTimeAsync(3 * minute);
  expect((await f.read(1)).current?.head).toBe(old.current?.head);
  expect((await f.read(101)).current?.state).toBe('closed');
  expect((await f.read(102)).current?.state).toBe('merged');
  await stop();
  f.pulls.length = 0;
  f.restart();
  expect(await f.read(300)).toMatchObject({ current: null, url: null });
  stop = f.start();
  await vi.advanceTimersByTimeAsync(35_000);
  expect(f.pulls).toHaveLength(300);
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  f.state.revoked = true;
  await vi.advanceTimersByTimeAsync(26_000);
  for (const number of [1, 101, 102, 300]) expect(await f.read(number)).toMatchObject({ current: null, url: null });
  await stop();
});

it('15분째 느린 조회가 겹쳐도 열린 PR이 먼저 갱신되고 각 주기의 두 배가 지나면 결과가 만료된다', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(15 * minute - 1);
  const slow = await f.read(1);
  f.pulls.length = 0;
  f.state.head = 'c'.repeat(40);
  await vi.advanceTimersByTimeAsync(2_801);
  expect(f.pulls.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => i + 281));
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  // 느린 PR의 새 커밋이 먼저 확인됐다. 후속 검사가 끝나기 전에는 이전 통과를 노출하지 않는다.
  const pending = await f.read(1);
  expect(pending.current).toBeNull();
  expect(Date.parse(pending.checkedAt)).toBeGreaterThan(Date.parse(slow.checkedAt));
  await vi.advanceTimersByTimeAsync(32_000);
  expect((await f.read(1)).current?.head).toBe(f.state.head);
  await stop();
  await vi.advanceTimersByTimeAsync(2 * minute);
  expect((await f.read(300)).current).toBeNull();
  expect((await f.read(102)).current).not.toBeNull();
  await vi.advanceTimersByTimeAsync(28 * minute);
  expect((await f.read(102)).current).toBeNull();
});

it('300건 전부 열린 때에도 두 번째 1분 안에 마지막 PR의 새 커밋을 확인한다', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.rows.forEach((row) => { row.ended = false; });
  f.state.allOpen = true;
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(35_000);
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  f.state.head = 'd'.repeat(40);
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.pulls).toHaveLength(600);
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  await stop();
});

it('재시작 직후 설치 확인이 늦거나 실패하면 권한을 다시 확인할 때까지 이름을 공개하지 않는다', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(35_000);
  expect((await f.read(300)).url).toBeTruthy();
  f.state.revoked = true;
  await vi.advanceTimersByTimeAsync(26_000);
  await stop();
  f.state.revoked = false;
  f.state.unavailable = true;
  f.restart();
  const shutdown = f.start();
  await vi.advanceTimersByTimeAsync(100);
  expect((await f.read(300)).url).toBeNull();
  await vi.advanceTimersByTimeAsync(900);
  expect((await f.read(300)).url).toBeNull();
  f.state.unavailable = false;
  await vi.advanceTimersByTimeAsync(minute);
  expect((await f.read(300)).url).toBe('https://github.com/team/example/pull/300');
  await vi.advanceTimersByTimeAsync(35_000);
  await shutdown();
});

it('다른 설치 9건의 지연과 같은 설치의 다른 저장소 거절이 정상 저장소의 확인을 막지 않는다', async () => {
  vi.useFakeTimers();
  const f = fixture([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(55_000);
  expect((await f.read(300)).current?.head).toBe(f.state.head);
  await stop();
});

it('느린 조회가 실패한 뒤에는 표시만 지우고 다음 시도까지 15분을 기다린다', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(15 * minute - 1);
  f.state.prFailure = true;
  await vi.advanceTimersByTimeAsync(30_001);
  expect((await f.read(1)).current).toBeNull();
  f.pulls.length = 0;
  f.state.prFailure = false;
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.pulls).toHaveLength(20);
  await stop();
});

it('다른 설치의 인증 지연이 40초를 넘어도 정상 설치의 진행 중인 PR은 갱신한다', async () => {
  vi.useFakeTimers();
  const f = fixture(Array.from({ length: 81 }, (_, index) => index + 11));
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(75_000);
  expect((await f.read(281)).current?.head).toBe(f.state.head);
  await vi.advanceTimersByTimeAsync(40_000);
  await stop();
});
