import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { type Pool, ScopeError } from '@mandu/db';
import { join, sep } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Oidc } from './auth/oidc.js';
import { registerAuthRoutes } from './auth/routes.js';
import type { Config } from './config.js';
import { forbidden, HttpError, invalidRequest, rateLimited, versionConflict } from './errors.js';
import { registerInvitationRoutes } from './projects/invitations.js';
import { registerProjectRoutes } from './projects/routes.js';
import { registerTaskRoutes } from './tasks/routes.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// API와 로그인, 정적 파일 자리에는 화면 파일을 대신 주지 않는다.
const RESERVED = /^\/(api|auth|assets|healthz)(\/|$)/;
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

export interface AppDeps {
  config: Config;
  pool: Pool;
  oidc: Oidc;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: { level: config.logLevel, redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
    // 제어 JSON의 상한(256 KiB). 파일은 별도 경로로 받는다.
    bodyLimit: 256 * 1024,
    trustProxy: config.trustProxy,
    // 정의하지 않은 필드는 조용히 지우지 않고 거절하며, 값의 형식을 임의로 바꿔 받지 않는다.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });
  await app.register(cookie);
  // 같은 주소에서 오는 요청 수를 제한한다. 프록시 뒤에서는 MANDU_TRUST_PROXY를 켜야 사용자별로 센다.
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.perMinute,
    timeWindow: 60_000,
    errorResponseBuilder: (_request, context) => rateLimited(Math.max(1, Math.ceil(context.ttl / 1000))),
  });

  // 상태를 바꾸는 요청은 Mandu 화면에서 보낸 것만 받는다. 쿠키가 자동으로 실리는 다른 사이트의 요청을 막는다.
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.headers.origin !== config.publicUrl.origin) throw forbidden();
  });

  app.addHook('onSend', async (_request, reply) => {
    // 이름에 내용 지문이 든 화면 파일만 저장을 허용하고(아래에서 지정) 나머지는 저장하지 않게 한다.
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    // 같은 출처의 파일만 불러오고, 다른 사이트가 이 화면을 프레임에 넣지 못하게 한다.
    reply.header('content-security-policy', CONTENT_SECURITY_POLICY);
    reply.header('x-frame-options', 'DENY');
  });

  app.setErrorHandler((raised, request, reply) => {
    const error = translate(raised);
    if (error instanceof HttpError) return reply.code(error.status).send(error.toBody());
    const status = (error as { statusCode?: unknown }).statusCode;
    if (status === 413) return reply.code(413).send({ kind: 'error', code: 'too_large', message: 'Request is too large' });
    // 형식 오류처럼 프레임워크가 요청 쪽 잘못으로 분류한 것은 서버 오류로 기록하지 않는다.
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({ kind: 'error', code: 'invalid_request', message: 'Invalid request' });
    }
    // 내부 오류의 내용은 응답에 싣지 않고 로그에만 남긴다.
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ kind: 'error', code: 'unavailable', message: 'Something went wrong' });
  });

  const unknownPath = { kind: 'error', code: 'invalid_request', message: 'Unknown path' } as const;
  if (config.webDir !== undefined) {
    // 설치 경로에 assets라는 폴더 이름이 있어도 화면 파일이 오래 저장되지 않게, 화면 폴더 안의 assets만 본다.
    const assetsDir = join(config.webDir, 'assets') + sep;
    await app.register(fastifyStatic, {
      root: config.webDir,
      // 화면 안의 주소(/projects/...)는 파일이 아니므로 아래에서 직접 화면 파일을 돌려준다.
      wildcard: false,
      index: false,
      dotfiles: 'deny',
      cacheControl: false,
      setHeaders: (response, path) => {
        if (path.startsWith(assetsDir)) response.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
  }
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (request, reply) => {
    const path = normalizePath(request.url);
    const isPage =
      config.webDir !== undefined &&
      path !== null &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !RESERVED.test(path) &&
      // 마지막 구간에 확장자가 있으면 파일을 찾는 요청이다. 없는 파일에 화면을 대신 주지 않는다.
      !/\.[A-Za-z0-9]+$/.test(path);
    if (isPage) return reply.sendFile('index.html');
    return reply.code(404).send(unknownPath);
  });

  app.get('/healthz', { config: { rateLimit: false } }, async () => ({ status: 'ok' }));
  registerAuthRoutes(app, deps);
  registerProjectRoutes(app, deps);
  registerInvitationRoutes(app, deps);
  registerTaskRoutes(app, deps);
  return app;
}

/** 대소문자, 겹친 빗금, %XX 표기를 정리한 경로. 풀 수 없는 주소는 null. */
function normalizePath(url: string): string | null {
  try {
    return decodeURIComponent(url.split('?', 1)[0] ?? '/').replace(/\/+/g, '/').toLowerCase();
  } catch {
    return null;
  }
}

/** DB 함수와 범위 적용이 알려 준 거절 사유를 응답 오류로 바꾼다. */
function translate(error: unknown): unknown {
  if (error instanceof ScopeError) return error.code === 'project_not_found' ? forbidden() : error;
  const code = (error as { code?: unknown }).code;
  if (code === 'MD403') return forbidden();
  if (code === 'MD409') return versionConflict();
  if (code === 'MD400') return invalidRequest((error as { message?: string }).message);
  // 글자로 저장할 수 없는 값(NUL 등)은 요청 쪽 잘못이다.
  // 짝이 맞지 않는 글자 조각이나 범위를 벗어난 숫자도 요청 쪽 잘못이다.
  if (code === '22021' || code === '22P05' || code === '22P02' || code === '22003') return invalidRequest();
  return error;
}
