import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { findSession, type Pool, type SessionUser, withScope } from '@mandu/db';
import type { Config } from '../config.js';
import { HttpError } from '../errors.js';
import type { Oidc } from './oidc.js';

// DB만으로는 복호화할 수 없다. 쿠키 지문과 별도 용도로 키를 파생하고 세션과 계정, 발급자에 묶는다.
function refreshKey(config: Config, hash: Buffer, userId: string) {
  return hkdfSync('sha256', config.sessionSecret, hash, JSON.stringify(['mandu-oidc-v1', userId, config.oidc.issuer.href, config.oidc.clientId]), 32);
}

export function sealRefresh(config: Config, hash: Buffer, userId: string, token: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', refreshKey(config, hash, userId), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

function openRefresh(config: Config, hash: Buffer, userId: string, sealed: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', refreshKey(config, hash, userId), sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
}

const unavailable = () => new HttpError(503, 'unavailable', 'Sign-in service unavailable');

// 갱신 중인 다른 요청은 같은 토큰을 다시 보내지 않고 결과를 기다린다. 기다리는 동안에도 DB 연결을 놓는다.
export async function recheckSession(pool: Pool, config: Config, oidc: Oidc, hash: Buffer, userId: string): Promise<SessionUser | null> {
  const check = randomUUID();
  const scope = { userId, access: 'write' } as const;
  const sealed = await withScope(pool, scope, async (tx) => {
    const { rows } = await tx.query<{ token: Buffer | null }>('select mandu.begin_session_refresh($1, $2) as token', [hash, check]);
    return rows[0]?.token;
  });
  if (sealed) {
    let next: string | null;
    try {
      next = await oidc.refresh(openRefresh(config, hash, userId, sealed));
    } catch {
      // 통신 오류에 토큰이나 응답 본문이 들어 있을 수 있다. 일시 장애로 세션을 끝내거나 확인 기한을 늘리지 않는다.
      throw unavailable();
    }
    const replacement = next === null ? null : sealRefresh(config, hash, userId, next);
    await withScope(pool, scope, async (tx) => {
      await tx.query('select mandu.finish_session_refresh($1, $2, $3)', [hash, check, replacement]);
    });
  }

  // 통신 중 로그아웃, 계정 정지, 권한 변경도 다시 반영한다.
  for (let attempt = 0; attempt < 25; attempt++) {
    const current = await findSession(pool, hash);
    if (!current?.refreshDue) return current;
    if (sealed) break;
    await delay(200);
  }
  throw unavailable();
}
