import { randomUUID } from 'node:crypto';
import { type Config, readToken } from './config.js';

/* Mandu 클라이언트. 도구는 이 인터페이스만 안다.
   지금은 워커 주소(/worker/v1)를 HTTPS로 직접 부른다. 워커 프로세스가 생기면 같은 인터페이스의 로컬 소켓 구현으로 바꾼다.
   - 토큰은 호출마다 파일에서 읽어 Authorization 헤더로만 보낸다. 주소, 본문, 오류, 기록에 싣지 않는다.
   - 쓰기는 요청 번호(operationId)를 여기서 만들고, 응답을 받지 못해 다시 보낼 때 같은 번호를 쓴다. 서버가 한 번만 처리한다.
   - 그림 올리기는 서버에 요청 번호가 없어 다시 보내지 않는다(두 장이 붙을 수 있다).
   - 서버의 오류 본문을 그대로 넘기지 않는다. 고정된 오류 코드와 사유 낱말만 꺼낸다. */

/** 서버가 돌려주는 오류 코드(공유 계약)와, 서버에 닿지 못했을 때의 `unreachable`. */
const CODES = ['invalid_request', 'too_large', 'unauthenticated', 'forbidden', 'version_conflict', 'operation_conflict', 'rate_limited', 'unavailable'] as const;
export type ErrorCode = (typeof CODES)[number] | 'unreachable';

// 서버가 400에 싣는 고정된 사유 낱말(예: task.gate_by_other). 이 모양이 아닌 글은 버린다.
const REASON = /^[a-z]+\.[a-z_]{1,60}$/;

export class ManduApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /** 서버의 고정된 사유 낱말. 없으면 null. */
  readonly reason: string | null;
  readonly retryAfterSeconds: number | null;
  /** 요청이 서버에서 처리됐는지 알 수 없는 실패(응답을 받지 못함). 그림 올리기에서만 뜻이 있다. */
  readonly outcomeUnknown: boolean;

  constructor(status: number, code: ErrorCode, reason: string | null = null, retryAfterSeconds: number | null = null, outcomeUnknown = false) {
    super(reason === null ? code : `${code}: ${reason}`);
    this.name = 'ManduApiError';
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
    this.outcomeUnknown = outcomeUnknown;
  }
}

export type Query = Record<string, string | number | undefined>;

export interface ManduClient {
  get(path: string, query?: Query, signal?: AbortSignal): Promise<unknown>;
  /** 쓰기. 요청 번호를 만들어 붙인다. 새로 만드는 요청의 예상 버전은 0이다. */
  write(method: 'POST' | 'PATCH', path: string, expectedVersion: number, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** 그림 올리기. 다시 보내지 않는다. */
  upload(path: string, name: string, contentType: string, bytes: Uint8Array, signal?: AbortSignal): Promise<unknown>;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  readToken?: (tokenFile: string) => Promise<string>;
  newOperationId?: () => string;
  /** 요청 하나를 기다리는 시간. */
  timeoutMs?: number;
  /** 다시 보내기 전에 쉬는 시간. */
  retryDelayMs?: number;
}

/** 응답 본문으로 읽는 가장 큰 크기. 업무 상세는 수백 KiB를 넘지 않는다. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ManduApiError(response.status, 'unavailable');
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

export function errorOf(status: number, body: unknown): ManduApiError {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const known = CODES.find((code) => code === record.code);
  // 본문을 읽지 못했으면 상태 코드로만 판단한다. 모르는 실패는 일시적인 것으로 보지 않고 unavailable로 둔다.
  const code: ErrorCode = known ?? (status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : status >= 500 ? 'unavailable' : 'invalid_request');
  const reason = typeof record.message === 'string' && REASON.test(record.message) ? record.message : null;
  const retryAfter = typeof record.retryAfterSeconds === 'number' && Number.isFinite(record.retryAfterSeconds) ? Math.min(Math.max(1, Math.ceil(record.retryAfterSeconds)), 3600) : null;
  return new ManduApiError(status, code, reason, retryAfter);
}

export function createClient(config: Config, options: ClientOptions = {}): ManduClient {
  const send = options.fetch ?? fetch;
  const tokenOf = options.readToken ?? readToken;
  const newOperationId = options.newOperationId ?? randomUUID;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const retryDelayMs = options.retryDelayMs ?? 500;

  async function once(method: string, path: string, query: Query | undefined, headers: Record<string, string>, body: NonNullable<RequestInit['body']> | undefined, signal: AbortSignal | undefined): Promise<unknown> {
    // 경로는 도구가 정한 고정된 모양이다. 워커 주소 밖으로 나가는 요청을 만들지 않는다.
    if (!path.startsWith('/worker/v1/')) throw new Error('Only worker paths can be requested');
    const url = new URL(path, config.origin);
    // 풀어 쓴 주소가 정한 출처의 워커 주소 안에 있는지 다시 확인한다. 경로에 든 값으로 다른 경로나 다른 곳을 가리키지 못한다.
    if (url.origin !== config.origin || !url.pathname.startsWith('/worker/v1/')) throw new Error('Only worker paths can be requested');
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
    // 토큰은 요청마다 다시 읽는다. 파일이 잘못됐으면 여기서 ConfigError로 끝나고 요청을 보내지 않는다.
    let token = await tokenOf(config.tokenFile);
    const timeout = AbortSignal.timeout(timeoutMs);
    const attempt = async (): Promise<Response> => {
      try {
        return await send(url, {
          method,
          headers: { accept: 'application/json', ...headers, authorization: `Bearer ${token}` },
          ...(body === undefined ? {} : { body }),
          // 다른 주소로 넘기는 응답을 따라가지 않는다. 토큰이 정한 주소 밖으로 나가지 않게 한다.
          redirect: 'error',
          signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        });
      } catch {
        // 연결 실패, 시간 초과, 취소. 원인 글에는 주소가 들어 있을 수 있어 싣지 않는다.
        throw new ManduApiError(0, 'unreachable', null, null, true);
      }
    };
    let response = await attempt();
    if (response.status === 401) {
      // 이 서버의 다른 프로세스가 그사이 토큰을 교체했을 수 있다(옛 토큰은 다음 토큰을 처음 쓴 순간 끝난다).
      // 파일을 다시 읽어 토큰이 바뀌었으면 새 토큰으로 한 번만 다시 보낸다. 같은 본문과 같은 요청 번호라 두 번 처리되지 않는다.
      const latest = await tokenOf(config.tokenFile).catch(() => token);
      if (latest !== token) {
        await response.body?.cancel().catch(() => undefined);
        token = latest;
        response = await attempt();
      }
    }
    let parsed: unknown;
    try {
      parsed = await readJson(response);
    } catch (error) {
      if (error instanceof ManduApiError) throw error;
      throw new ManduApiError(0, 'unreachable', null, null, true);
    }
    if (!response.ok) throw errorOf(response.status, parsed);
    return parsed;
  }

  /** 응답을 받지 못했거나 서버가 일시적으로 실패했으면 같은 요청을 한 번만 다시 보낸다. */
  async function withRetry(signal: AbortSignal | undefined, run: () => Promise<unknown>): Promise<unknown> {
    try {
      return await run();
    } catch (error) {
      const retryable = error instanceof ManduApiError && (error.code === 'unreachable' || error.status >= 500);
      if (!retryable || signal?.aborted === true) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      return run();
    }
  }

  return {
    get: (path, query, signal) => withRetry(signal, () => once('GET', path, query, {}, undefined, signal)),
    write: (method, path, expectedVersion, params, signal) => {
      // 요청 번호와 본문은 재시도 밖에서 한 번만 만든다. 다시 보내는 요청이 글자 하나까지 같아야 서버가 같은 요청으로 본다.
      const body = JSON.stringify({ update: { operationId: newOperationId(), expectedVersion }, params });
      return withRetry(signal, () => once(method, path, undefined, { 'content-type': 'application/json' }, body, signal));
    },
    upload: (path, name, contentType, bytes, signal) => once('POST', path, { name }, { 'content-type': contentType }, bytes as NonNullable<RequestInit['body']>, signal),
  };
}
