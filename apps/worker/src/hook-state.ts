import { createHmac, randomBytes } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/* 훅이 이 서버에 두는 작은 상태. 훅은 부를 때마다 새 프로세스라, 신호를 줄이려면 마지막에 무엇을 보냈는지 적어 두어야 한다.
   - 폴더는 0700, 파일은 0600이다. 대화마다 파일 하나이고 파일 이름은 세션을 구분하는 값(아래)이다. 도구의 세션 번호, 폴더, 대화의 내용은 적지 않는다.
   - 여러 훅이 동시에 돌아도 되게 잠금 파일 안에서 고치고, 임시 파일에 쓴 뒤 이름을 바꾼다. 쓰다 만 파일이 읽히지 않는다.
   - 상태를 잃어도 틀린 것이 Mandu에 남지 않는다. 다음 쓰기 때 다시 이어진다. */

export interface HookState {
  /** 이어진 업무. 서버가 이어져 있지 않다고 답하면 null. */
  task: string | null;
  /** 마지막으로 바꾼 상태와 그 신호의 시각(ms). 늦게 돈 훅이 되돌리지 못하게 견준다. */
  state: 'working' | 'waiting' | 'ended';
  at: number;
  /** 다음 활동 신호를 보낼 수 있는 때(ms). */
  nextSendAt: number;
  /** 마지막 진행 상황 뒤에 도구를 쓴 적이 있는지. */
  worked: boolean;
  /** 진행 상황을 마지막으로 청한 때(ms). 청한 적이 없으면 0. */
  askedAt: number;
  /** 연결 신호를 보내지 못했는지. 다음에 보낼 때 활동 대신 연결을 다시 보낸다. */
  pending: boolean;
}

/** 잠금을 쥔 프로세스가 죽었다고 보는 시간. 훅이 스스로 끝나는 가장 긴 시간보다 길다. */
const STALE_LOCK_MS = 10_000;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const STATE_FILE = /^[A-Za-z0-9_-]{43}\.json(\.lock|\.[0-9a-f]{12}\.tmp)?$/;

export function stateDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const base = env.XDG_STATE_HOME;
  return join(base !== undefined && isAbsolute(base) ? base : join(home, '.local', 'state'), 'mandu', 'hooks');
}

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

function writeNew(path: string, text: string): void {
  // wx: 이미 있는 파일이나 남이 걸어 둔 링크를 따라가 쓰지 않는다.
  const file = openSync(path, 'wx', 0o600);
  try {
    writeSync(file, text);
  } finally {
    closeSync(file);
  }
}

/** 이 서버의 열쇠. 처음 부를 때 만든다. 동시에 만들면 먼저 만든 것을 함께 쓴다. */
function hostKey(dir: string): Buffer {
  const path = join(dir, 'key');
  const read = () => {
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url');
    if (key.length !== 32) throw new Error('bad key');
    return key;
  };
  try {
    return read();
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
  }
  // 다 쓴 파일만 보이게 임시 파일에 쓴 뒤 이름을 붙인다. 이름 붙이기(link)는 이미 있으면 실패하므로 먼저 만든 열쇠 하나만 남는다.
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  writeNew(temp, randomBytes(32).toString('base64url'));
  try {
    linkSync(temp, path);
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  return read();
}

/**
 * 세션을 구분하는 값. 도구의 세션 번호를 이 서버에만 있는 열쇠로 섞은 32바이트라, Mandu가 받아도 원래 번호를 알 수 없다.
 * Mandu 주소를 함께 섞어, 두 Mandu에 붙은 서버의 상태가 서로 섞이지 않는다.
 */
export function sessionKeyOf(dir: string, origin: string, sessionId: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return createHmac('sha256', hostKey(dir)).update(`${origin}\n${sessionId}`, 'utf8').digest('base64url');
}

const statePath = (dir: string, key: string) => join(dir, `${key}.json`);

export function readState(dir: string, key: string): HookState | null {
  try {
    const value = JSON.parse(readFileSync(statePath(dir, key), 'utf8')) as Partial<HookState>;
    const number = (item: unknown) => (typeof item === 'number' && Number.isFinite(item) ? item : 0);
    return {
      task: typeof value.task === 'string' ? value.task : null,
      state: value.state === 'waiting' || value.state === 'ended' ? value.state : 'working',
      at: number(value.at),
      nextSendAt: number(value.nextSendAt),
      worked: value.worked === true,
      askedAt: number(value.askedAt),
      pending: value.pending === true,
    };
  } catch {
    return null;
  }
}

export function writeState(dir: string, key: string, state: HookState): void {
  const path = statePath(dir, key);
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeNew(temp, JSON.stringify(state));
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** 이 프로세스가 쥔 잠금. 시간 제한으로 갑자기 끝날 때 풀려고 적어 둔다. */
let held: string | null = null;

export function releaseLock(): void {
  if (held === null) return;
  try {
    unlinkSync(held);
  } catch {
    // 이미 없으면 그만이다.
  }
  held = null;
}

/** 이 대화의 잠금을 얻는다. waitMs 안에 얻지 못하면 false. 오래된 잠금은 쥔 프로세스가 죽은 것으로 보고 지운다. */
export async function acquireLock(dir: string, key: string, waitMs: number): Promise<boolean> {
  const path = `${statePath(dir, key)}.lock`;
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      writeNew(path, '');
      held = path;
      return true;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_LOCK_MS) {
        unlinkSync(path);
        continue;
      }
    } catch {
      continue;
    }
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** 30일 동안 쓰지 않은 대화의 상태를 지운다. 이 폴더의 우리 파일만 지운다. */
export function sweep(dir: string, now: number = Date.now()): void {
  for (const name of readdirSync(dir)) {
    if (!STATE_FILE.test(name)) continue;
    try {
      if (now - statSync(join(dir, name)).mtimeMs > KEEP_MS) unlinkSync(join(dir, name));
    } catch {
      // 다른 훅이 먼저 지웠다.
    }
  }
}
