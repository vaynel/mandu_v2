import { beginLogin, type Pool, signIn, takeLogin } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import { forbidden, invalidRequest } from '../errors.js';
import { UUID } from '../operations.js';
import type { Oidc } from './oidc.js';
import { safeReturnTo } from './return-to.js';
import { currentUser, newToken, requireUser, sessionCookies, startSession, stopSession, tokenHash } from './session.js';

const LOGIN_ATTEMPT_SECONDS = 10 * 60;

export function registerAuthRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool; oidc: Oidc }): void {
  const { config, pool, oidc } = deps;
  const cookies = sessionCookies(config);
  // 로그인 경로는 로그인 전에도 DB에 쓰므로 같은 주소의 요청 수를 따로 낮게 제한한다.
  const limited = { config: { rateLimit: { max: config.rateLimit.authPerMinute, timeWindow: 60_000 } } };

  // 로그인 시작: 대조할 값을 DB에 두고, 그 값을 찾는 열쇠만 쿠키로 준 뒤 Keycloak으로 보낸다.
  app.get('/auth/login', limited, async (request, reply) => {
    const returnTo = safeReturnTo((request.query as { returnTo?: unknown }).returnTo);
    const { reauthProject } = request.query as { reauthProject?: unknown };
    if (reauthProject !== undefined && (typeof reauthProject !== 'string' || !new RegExp(UUID).test(reauthProject))) throw invalidRequest();
    const deletion = reauthProject ? { project: reauthProject, userId: (await requireUser(pool, config, request)).id } : undefined;
    const start = await oidc.start(!!deletion);
    const attempt = newToken();
    const hash = tokenHash(config.sessionSecret, attempt);
    if (hash === null) throw new Error('Generated login token has an unexpected format');
    await beginLogin(pool, hash, { state: start.state, nonce: start.nonce, codeVerifier: start.codeVerifier, returnTo, ...(deletion && { deletion }) });
    reply.setCookie(cookies.login, attempt, cookies.options(LOGIN_ATTEMPT_SECONDS, '/auth'));
    return reply.redirect(start.url.href, 302);
  });

  // Keycloak에서 돌아옴: 이 브라우저가 시작한 시도인지 확인하고, 로그인 결과를 검증한 뒤 세션을 만든다.
  app.get('/auth/callback', limited, async (request, reply) => {
    const hash = tokenHash(config.sessionSecret, request.cookies[cookies.login]);
    reply.clearCookie(cookies.login, cookies.options(0, '/auth'));
    // 시도는 성공하든 실패하든 한 번만 쓸 수 있다.
    const attempt = hash === null ? null : await takeLogin(pool, hash);
    if (attempt === null) {
      // 이미 끝난 로그인의 주소를 브라우저가 다시 연 경우(뒤로 가기, 새로 고침)는 오류 대신 첫 화면으로 보낸다.
      // 새 세션을 만들지 않으므로 지금 로그인돼 있는 사람에게만 해당한다.
      if ((await currentUser(pool, config, request)) !== null) return reply.redirect('/', 302);
      throw invalidRequest('Login could not be completed. Start again.');
    }

    let login;
    try {
      // 주소는 설정한 공개 주소와 고정 경로로만 만든다. 요청의 Host나 경로를 믿지 않는다.
      const query = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
      login = await oidc.finish(new URL(`/auth/callback${query}`, config.publicUrl), attempt);
    } catch {
      request.log.warn('login response rejected');
      throw invalidRequest('Login could not be completed. Start again.');
    }
    const user = await signIn(pool, login);
    // 정지된 계정은 로그인 서버에서 인증되더라도 받지 않는다.
    if (user === null) throw forbidden();
    if (attempt.deletion && (user.id !== attempt.deletion.userId || !login.authenticatedAt)) throw forbidden();
    const deletion = attempt.deletion && login.authenticatedAt
      ? { project: attempt.deletion.project, authenticatedAt: login.authenticatedAt } : undefined;
    await startSession(pool, config, reply, user.id, login.refreshToken, deletion);
    return reply.redirect(attempt.returnTo, 302);
  });

  // 로그아웃: 이 세션을 끝내고, 로그인 서버의 세션도 끝낼 수 있는 주소를 알려 준다.
  // 그 주소로 가지 않으면 같은 브라우저에서 다시 로그인할 때 비밀번호를 묻지 않는다.
  // 출처 확인은 app.ts의 공통 검사에서 한다.
  app.post('/auth/logout', limited, async (request, reply) => {
    await stopSession(pool, config, request, reply);
    return reply.code(200).send({ redirectTo: oidc.logoutUrl() });
  });
}
