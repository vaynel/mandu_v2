import { createHmac, randomBytes } from 'node:crypto';
import { createSession, endSession, findSession, type Pool, type SessionUser } from '@mandu/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Oidc } from './oidc.js';
import { recheckSession, sealRefresh } from './refresh.js';
import type { Config } from '../config.js';
import { invalidRequest, unauthenticated } from '../errors.js';

/* 로그인 세션.
   쿠키에는 무작위 값만 담고 DB에는 서버 비밀값으로 만든 지문만 둔다. 요청마다 DB에서 세션과 계정의 현재 상태를 다시 읽는다.
   프로젝트 권한은 여기서 판단하지 않는다. 각 요청이 withScope로 연 트랜잭션에서 행 보안이 판단한다. */

export interface SessionCookies {
  session: string;
  login: string;
  options(maxAgeSeconds: number, path?: string): {
    httpOnly: true;
    sameSite: 'lax';
    secure: boolean;
    path: string;
    maxAge: number;
  };
}

/** https에서는 다른 하위 도메인이 덮어쓸 수 없는 __Host- 쿠키를 쓴다. */
export function sessionCookies(config: Config): SessionCookies {
  const secure = config.publicUrl.protocol === 'https:';
  return {
    session: secure ? '__Host-mandu_session' : 'mandu_session',
    login: secure ? '__Host-mandu_login' : 'mandu_login',
    // __Host- 쿠키는 Path=/ 여야 하므로 https에서는 경로를 좁히지 않는다.
    options: (maxAgeSeconds, path = '/') => ({ httpOnly: true, sameSite: 'lax', secure, path: secure ? '/' : path, maxAge: maxAgeSeconds }),
  };
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * 쿠키 값의 지문(HMAC-SHA-256). 형식이 다르면 조회하지 않도록 null을 돌려준다.
 * 비밀값에 묶여 있어, DB에 세션 행을 직접 넣을 수 있는 사람도 그 행에 맞는 쿠키 값을 만들 수 없다.
 */
export function tokenHash(secret: string, token: string | undefined): Buffer | null {
  if (token === undefined || !TOKEN.test(token)) return null;
  return createHmac('sha256', secret).update(token, 'utf8').digest();
}

export async function startSession(pool: Pool, config: Config, reply: FastifyReply, userId: string, refreshToken: string,
  deletion?: { project: string; authenticatedAt: Date },
): Promise<void> {
  const cookies = sessionCookies(config);
  const token = newToken();
  const hash = tokenHash(config.sessionSecret, token);
  if (hash === null) throw new Error('Generated session token has an unexpected format');
  await createSession(pool, hash, userId, config.sessionTtlSeconds, sealRefresh(config, hash, userId, refreshToken), deletion);
  reply.setCookie(cookies.session, token, cookies.options(config.sessionTtlSeconds));
}

export async function stopSession(pool: Pool, config: Config, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const cookies = sessionCookies(config);
  const hash = tokenHash(config.sessionSecret, request.cookies[cookies.session]);
  if (hash !== null) await endSession(pool, hash);
  reply.clearCookie(cookies.session, cookies.options(0));
}

declare module 'fastify' {
  interface FastifyInstance {
    oidc: Oidc;
  }
}

// 기록에 사용자를 이미 붙인 요청. 한 요청에서 계정을 두 번 찾아도 한 번만 붙인다.
const identified = new WeakSet<FastifyRequest>();

/** 요청의 세션 쿠키로 로그인한 계정을 찾는다. 없거나 만료됐거나 정지된 계정이면 null. */
export async function currentUser(pool: Pool, config: Config, request: FastifyRequest): Promise<SessionUser | null> {
  const hash = tokenHash(config.sessionSecret, request.cookies[sessionCookies(config).session]);
  const user = hash === null ? null : await findSession(pool, hash);
  // 이 요청의 남은 기록(거절, 오류, 요청 끝)에 누구의 요청인지 남긴다. 공개 id만 적고 세션 값이나 이름은 적지 않는다.
  if (user !== null && !identified.has(request)) {
    identified.add(request);
    request.log = request.log.child({ user: user.publicId });
  }
  if (hash && user?.refreshDue) return recheckSession(pool, config, request.server.oidc, hash, user.id);
  return user;
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 로그인한 계정을 돌려준다. 로그인하지 않았으면 401로 거절한다.
 * AI 팀원의 브라우저 세션은 읽기만 된다. 화면을 열어 확인하고 그림을 찍는 데 쓰는 세션이고, 쓰기는 토큰과 워커 주소(/worker/v1)로만 한다.
 * 최종 판단은 DB가 한다(mandu_private.require_user가 AI 계정의 쓰기 트랜잭션을 거절한다).
 * 여기서는 본문을 저장소에 쓰는 것 같은 일이 일어나기 전에 같은 사유로 먼저 거절할 뿐이다.
 */
export async function requireUser(pool: Pool, config: Config, request: FastifyRequest): Promise<SessionUser> {
  const user = await currentUser(pool, config, request);
  if (user === null) throw unauthenticated();
  if (user.kind === 'agent' && !READ_METHODS.has(request.method)) throw invalidRequest('session.read_only');
  return user;
}
