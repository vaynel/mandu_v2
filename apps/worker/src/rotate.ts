import { randomBytes } from 'node:crypto';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import * as z from 'zod/v4';
import { type ManduClient, ManduApiError } from './client.js';
import { type Config, ConfigError, readToken } from './config.js';
import { newToken, stageTokenFile, tokenHashText } from './token-file.js';

/* 토큰의 자동 교체. `mandu mcp`가 시작할 때와 그 뒤 하루에 한 번 부른다.
   - 지금 토큰의 만료가 10일 안이면 다음 토큰을 이 서버에서 만들어 지문만 보내고, 서버가 받아 준 뒤에 토큰 파일을 바꾼다.
   - 옛 토큰은 다음 토큰을 처음 쓴 순간에 끝난다. 그 전에는 살아 있어, 응답을 잃거나 파일을 바꾸기 전에 멈춰도 옛 토큰으로 다시 시도한다.
     어느 순간에 멈춰도 토큰 파일에는 쓸 수 있는 토큰이 들어 있다.
   - 한 서버의 여러 세션이 같은 토큰 파일을 쓴다. 교체는 토큰 파일 옆의 잠금 파일 안에서 하고, 잠근 뒤에 파일을 다시 읽어 이미 바뀌었으면 그만둔다.
   - 교체에 실패해도 도구 호출은 그대로 된다. 부르는 쪽이 종류만 표준 오류에 남기고 다음 확인에서 다시 한다.
   - 토큰의 원문은 통신, 표준 출력, 표준 오류, 오류 글에 싣지 않는다. */

/** 만료가 이만큼 남으면 교체한다. 14일 동안 쓰지 않으면 끝나는 규칙보다 짧아, 쓰고 있는 서버는 끊기지 않는다. */
export const ROTATE_WITHIN_MS = 10 * 86_400_000;
/** 이 시간이 지난 잠금 파일은 멈춘 프로세스가 남긴 것으로 본다. 교체 한 번은 길어도 요청 둘(각 30초)과 쉬는 시간이다. */
export const LOCK_STALE_MS = 120_000;

/**
 * fresh: 아직 교체할 때가 아님. rotated: 교체하고 파일을 바꿈. changed: 잠그는 사이 다른 프로세스가 이미 바꿈.
 * busy: 다른 프로세스가 교체하는 중(이번에는 물러난다).
 */
export type RotateOutcome = { state: 'fresh' | 'changed' | 'busy' } | { state: 'rotated'; expiresAt: string };

const deviceShape = z.object({ device: z.object({ tokenExpiresAt: z.string() }) });
const rotatedShape = z.object({ token: z.object({ expiresAt: z.string() }) });

export interface RotateOptions {
  now?: () => number;
  readToken?: (tokenFile: string) => Promise<string>;
  /** 새 토큰을 만드는 함수. 시험에서만 바꾼다. */
  newToken?: () => string;
}

/**
 * 잠금 파일을 만든다. 이미 있으면 null이다(다른 프로세스가 교체하는 중).
 * 낡은 잠금 파일은 지우되 이번에는 물러난다. 지우고 바로 잡으면, 같은 판단을 한 두 프로세스가 서로의 새 잠금을 지우고 함께 들어갈 수 있다.
 * 돌려주는 함수는 제 잠금일 때만 지운다.
 */
export async function acquireLock(path: string, now: () => number = Date.now): Promise<(() => Promise<void>) | null> {
  const mine = randomBytes(8).toString('hex');
  try {
    // wx: 이미 있으면 실패한다. 남이 걸어 둔 링크를 따라가 쓰지 않는다.
    const file = await open(path, 'wx', 0o600);
    try {
      await file.writeFile(`${mine}\n`, 'utf8');
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'EEXIST') throw error;
    const info = await lstat(path).catch(() => null);
    if (info !== null && now() - info.mtimeMs > LOCK_STALE_MS) await rm(path, { force: true }).catch(() => undefined);
    return null;
  }
  return async () => {
    try {
      if ((await readFile(path, 'utf8')).trim() === mine) await rm(path, { force: true });
    } catch {
      // 이미 없으면 할 일이 없다.
    }
  };
}

/**
 * 만료가 가까우면 토큰을 교체한다. 실패는 던진다(ManduApiError, ConfigError, 파일 오류). 던져도 토큰 파일은 전과 같다.
 * 요청은 client가 보낸다. client는 호출마다 토큰 파일을 읽으므로, 교체 요청은 지금 파일의 토큰(옛 토큰)으로 인증된다.
 */
export async function rotateIfDue(config: Config, client: ManduClient, options: RotateOptions = {}): Promise<RotateOutcome> {
  const now = options.now ?? Date.now;
  const tokenOf = options.readToken ?? readToken;
  const before = await tokenOf(config.tokenFile);
  const device = deviceShape.safeParse(await client.get('/worker/v1/device'));
  if (!device.success) throw new ManduApiError(200, 'unavailable');
  const expires = new Date(device.data.device.tokenExpiresAt).getTime();
  if (Number.isNaN(expires)) throw new ManduApiError(200, 'unavailable');
  if (expires - now() > ROTATE_WITHIN_MS) return { state: 'fresh' };

  const release = await acquireLock(`${config.tokenFile}.lock`, now);
  if (release === null) return { state: 'busy' };
  try {
    // 잠그는 사이 다른 프로세스가 교체를 마쳤으면 파일의 토큰이 달라져 있다. 그 토큰을 그대로 쓴다.
    if ((await tokenOf(config.tokenFile)) !== before) return { state: 'changed' };
    const token = (options.newToken ?? newToken)();
    const staged = await stageTokenFile(config.tokenFile, token);
    try {
      // 본문에는 다음 토큰의 지문만 있다. 응답을 받지 못하면 client가 같은 요청 번호로 한 번 다시 보내고, 서버는 저장한 결과를 돌려준다.
      const rotated = rotatedShape.safeParse(await client.write('POST', '/worker/v1/device/token', 0, { tokenHash: tokenHashText(token) }));
      if (!rotated.success) throw new ManduApiError(201, 'unavailable');
      // 답을 기다리는 사이 파일이 바뀌었으면(오래 멈췄다 깨어난 프로세스, 그사이의 다시 붙이기) 덮어쓰지 않는다. 지금 파일의 토큰이 더 새 것이다.
      if ((await tokenOf(config.tokenFile)) !== before) {
        await staged.discard();
        return { state: 'changed' };
      }
      await staged.commit();
      return { state: 'rotated', expiresAt: rotated.data.token.expiresAt };
    } catch (error) {
      await staged.discard();
      throw error;
    }
  } finally {
    await release();
  }
}

/** 교체 실패를 표준 오류에 적을 한 줄로 바꾼다. 서버의 글, 경로, 토큰은 싣지 않는다. */
export function explainRotateFailure(error: unknown): string {
  const kind = error instanceof ManduApiError ? error.code : error instanceof ConfigError ? 'config' : typeof (error as { code?: unknown } | null)?.code === 'string' && /^E[A-Z]+$/.test((error as { code: string }).code) ? (error as { code: string }).code : 'internal';
  // 사람이 이 서버를 붙인 지 180일이 되면 교체로는 더 잇지 못한다. 끝나기 전에 다시 붙이라고 알린다.
  if (error instanceof ManduApiError && error.reason === 'agent.reattach_due') {
    return '이 서버를 붙인 지 180일이 되어 토큰을 더 바꾸지 못합니다. 지금 토큰이 끝나기 전에 책임지는 사람이 Mandu의 내 설정에서 이 서버를 다시 붙여 주세요(mandu enroll --replace).';
  }
  return `토큰을 미리 바꾸지 못했습니다(${kind}). 지금 토큰은 그대로 씁니다. 다음 확인에서 다시 합니다.`;
}

/** 하루에 한 번 확인한다. */
export const CHECK_EVERY_MS = 86_400_000;
/** 다른 프로세스가 교체하는 중이었으면 이만큼 뒤에 한 번 더 본다. */
export const BUSY_RETRY_MS = 5 * 60_000;

/**
 * 시작할 때 한 번, 그 뒤 하루에 한 번 교체를 확인한다. 실패해도 던지지 않고 log로 종류만 알린다.
 * 타이머는 프로세스를 붙잡지 않는다(unref). 표준 입력이 닫히면 MCP 서버와 함께 끝난다.
 * 돌려주는 함수는 타이머를 멈춘다.
 */
export function scheduleRotation(config: Config, client: ManduClient, log: (message: string) => void, options: RotateOptions = {}): () => void {
  let retry: NodeJS.Timeout | undefined;
  let running = false;
  const check = async (again: boolean): Promise<void> => {
    // 앞선 확인이 아직 돌고 있으면 겹쳐 돌리지 않는다.
    if (running) return;
    running = true;
    try {
      const outcome = await rotateIfDue(config, client, options);
      if (outcome.state === 'rotated') log('토큰의 만료가 가까워 새 토큰으로 바꿨습니다. 옛 토큰은 새 토큰을 처음 쓸 때 끝납니다.');
      else if (outcome.state === 'busy' && again) {
        retry = setTimeout(() => void check(false), BUSY_RETRY_MS);
        retry.unref();
      }
    } catch (error) {
      log(explainRotateFailure(error));
    } finally {
      running = false;
    }
  };
  void check(true);
  const timer = setInterval(() => void check(true), CHECK_EVERY_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    if (retry !== undefined) clearTimeout(retry);
  };
}
