import type { ManduError } from '@mandu/contracts';

type ErrorCode = ManduError['code'];

/** 호출자에게 돌려줄 업무 오류. 본문은 공유 계약의 오류 형식이다. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  toBody(): ManduError {
    const body: ManduError = { kind: 'error', code: this.code, message: this.message };
    if (this.retryAfterSeconds !== undefined) body.retryAfterSeconds = this.retryAfterSeconds;
    return body;
  }
}

export const unauthenticated = () => new HttpError(401, 'unauthenticated', 'Sign in to continue');
/** 권한이 없는 대상과 없는 대상을 구분하지 않는다. */
export const forbidden = () => new HttpError(403, 'forbidden', 'Not found or not allowed');
export const rateLimited = (retryAfterSeconds: number) => new HttpError(429, 'rate_limited', 'Too many requests', retryAfterSeconds);
export const versionConflict = () => new HttpError(409, 'version_conflict', 'This changed since you read it. Reload and try again');
export const invalidRequest = (message = 'Invalid request') => new HttpError(400, 'invalid_request', message);
