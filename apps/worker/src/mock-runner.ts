import { fork, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

// 부팅 뒤의 경과 시간은 절전 시간도 포함한다. 중앙의 시각과 비교하지 않는다.
export function elapsed(): number {
  const value = Number(readFileSync('/proc/uptime', 'ascii').split(' ')[0]) * 1000;
  if (!Number.isFinite(value)) throw new Error('Missing boot clock');
  return value;
}

export type Result = 'completed' | 'failed' | 'terminated' | 'unknown';
const entry = process.argv[1]!;
const childEnv = { MANDU_DEV_MOCK_RUNS: '1' };

// 실행 파일, 하위 명령과 시험 동작 모두 이 설치 안에서만 정한다.
export function supervise(until: number) {
  const scenario = process.env.MANDU_MOCK_SCENARIO;
  const guard = fork(entry, ['worker', 'guard'], {
    execArgv: [],
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...childEnv, MANDU_MOCK_SCENARIO: scenario === 'fail' || scenario === 'orphan' ? scenario : 'normal' },
  });
  const result = new Promise<Result>((resolve) => {
    guard.once('message', (value) => resolve(value === 'completed' || value === 'failed' || value === 'terminated' ? value : 'unknown'));
    guard.once('error', () => resolve('unknown'));
    guard.once('close', () => resolve('unknown'));
  });
  function send(value: number) {
    if (guard.connected) guard.send(value, () => {});
  }
  send(until);
  return { result, extend: send, stop: () => send(0) };
}

function gone(group: number): boolean {
  try {
    process.kill(-group, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// 리더의 exit만으로는 증빙할 수 없다. 우리가 만든 전용 그룹 전체가 없어졌는지 확인한다.
async function terminate(group: number): Promise<boolean> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(-group, signal);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
    for (let i = 0; i < 20; i++) {
      await sleep(25);
      if (gone(group)) return true;
    }
  }
  return false;
}

export function guardRun(): void {
  if (!process.connected) return;
  let runner: ChildProcess | undefined;
  let closing = false;
  let deadline = elapsed() + 5000;
  const timer = setInterval(() => {
    if (!process.connected || elapsed() >= deadline) void finish('terminated');
  }, 100);
  async function finish(result: Result) {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    const group = runner?.pid;
    if (group !== undefined && !gone(group)) {
      if (result === 'completed') result = 'failed';
      if (!(await terminate(group))) result = 'unknown';
    }
    if (process.connected) process.send?.(result, () => process.exit(0));
    else process.exit(0);
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'disconnect'] as const) process.once(signal, () => void finish('terminated'));
  process.on('message', (until) => {
    if (closing) return;
    const now = elapsed();
    if (now >= deadline || typeof until !== 'number' || !Number.isFinite(until) || until <= now || until > now + 30_000) {
      void finish('terminated');
      return;
    }
    deadline = until;
    if (runner) return;
    runner = spawn(process.execPath, [entry, 'worker', 'mock'], {
      detached: true,
      stdio: 'ignore',
      env: { ...childEnv, MANDU_MOCK_SCENARIO: process.env.MANDU_MOCK_SCENARIO },
    });
    runner.once('error', () => void finish('failed'));
    runner.once('exit', (code) => void finish(code === 0 ? 'completed' : 'failed'));
  });
}

// 모의 실행기도 실제 하위 프로세스를 둔다. 한 번의 정상 실행은 갱신 주기보다 길다.
export function mockRun(): void {
  const mode = process.env.MANDU_MOCK_SCENARIO;
  const leaf = spawn(process.execPath, [entry, 'worker', 'leaf'], { env: childEnv, stdio: 'ignore' });
  leaf.once('error', () => process.exit(1));
  if (mode === 'orphan') setTimeout(() => process.exit(0), 300);
  else if (mode === 'fail') setTimeout(() => process.exit(1), 300);
  else leaf.once('exit', (code) => process.exit(code === 0 ? 0 : 1));
}
