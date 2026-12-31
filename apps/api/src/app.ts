import { registerPersonas } from './projects/personas.js';
import { registerMockRoutes } from './mock-runs.js';
import { registerGithubRoutes } from './github/routes.js';
import type { Github } from './github/service.js';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { type Pool, ScopeError } from '@mandu/db';
import { readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { registerActivityRoutes } from './activity/routes.js';
import { registerAgentRoutes } from './agents/routes.js';
import type { Oidc } from './auth/oidc.js';
import { registerAuthRoutes } from './auth/routes.js';
import { requireUser } from './auth/session.js';
import type { Config } from './config.js';
import { forbidden, HttpError, invalidRequest, rateLimited, versionConflict } from './errors.js';
import { registerNotificationRoutes } from './decisions/notifications.js';
import { registerDecisionRequestRoutes } from './decisions/requests.js';
import { registerDecisionRoutes } from './decisions/routes.js';
import { registerDocumentRoutes } from './documents/routes.js';
import { registerDashboardRoutes } from './projects/dashboard.js';
import { registerDeletionRoutes } from './projects/deletion.js';
import { registerInvitationRoutes } from './projects/invitations.js';
import { registerProjectRoutes } from './projects/routes.js';
import type { FileStore } from './tasks/files.js';
import { registerTaskRoutes } from './tasks/routes.js';
import { registerEnrollmentRoute, registerWorkerRoutes } from './worker/routes.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// API와 로그인, 정적 파일 자리에는 화면 파일을 대신 주지 않는다.
const RESERVED = /^\/(api|auth|assets|healthz|worker|cli)(\/|$)/;
// 묶은 `mandu` 명령을 내려 주는 두 파일. 이름은 코드에 적은 이 둘뿐이고 요청에서 온 값으로 경로를 만들지 않는다.
const CLI_FILES = [
  ['mandu.mjs', 'text/javascript; charset=utf-8'],
  ['mandu.mjs.sha256', 'text/plain; charset=utf-8'],
] as const;
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

// 한 번 https로 접속한 브라우저가 1년 동안 이 호스트에 https로만 접속하게 한다. 첫 접속을 http로 돌려 가로채는 것을 막는다.
// 같은 도메인의 다른 하위 도메인에는 다른 서비스가 있으므로 includeSubDomains와 preload는 넣지 않는다.
const STRICT_TRANSPORT_SECURITY = 'max-age=31536000';

// API 문서 화면(Swagger)은 자기 스타일을 문서 안에 직접 적는다. 그 경로에서만 스타일 제한을 푼다.
const DOCS_PATH = '/api/docs';
const DOCS_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');
// 문서에서 API를 묶어 보여 줄 이름. 주소의 앞부분으로 정한다.
const DOC_TAGS: Array<[RegExp, string]> = [
  [/^\/auth\//, '로그인'],
  [/^\/api\/v1\/(documents|document-requests|common-rules)|\/documents(\/|$)/, '문서'],
  [/^\/api\/v1\/(tasks|change-requests|decisions|decision-requests|notifications)|\/tasks(\/|$)/, '업무'],
  [/^\/api\/v1\/invitations|\/invitations(\/|$)/, '초대'],
  [/^\/api\/v1\/(projects|me)/, '프로젝트'],
  [/^\/api\/v1\/(agents|enrollments|devices)/, 'AI 팀원의 서버'],
];
DOC_TAGS.unshift([/^\/worker\//, 'AI 팀원(워커 주소)']);

// 보안 사건으로 따로 표시해 남기는 응답.
const DENIED: Record<number, string | undefined> = { 401: 'unauthenticated', 403: 'forbidden', 429: 'rate_limited' };

/** 주소에서 질의 값을 뺀 경로. */
function pathOnly(url: string): string {
  return url.split('?', 1)[0] ?? '';
}

/** 요청 기록에 적는 값. Fastify의 기본값에서 주소의 질의 값만 뺐다. 헤더와 본문은 기본값에도 없다. */
function requestForLog(request: FastifyRequest) {
  return { method: request.method, url: pathOnly(request.url), host: request.host, remoteAddress: request.ip };
}

export interface AppDeps {
  github?: Github;
  config: Config;
  pool: Pool;
  oidc: Oidc;
  /** 그림의 저장소. 시험에서만 넘긴다. 넘기지 않으면 설정의 폴더에 만든다. */
  fileStore?: FileStore;
  /** 로그를 받을 곳. 시험에서 무엇이 기록되는지 볼 때만 넘긴다. 넘기지 않으면 표준 출력에 쓴다. */
  logStream?: { write(line: string): void };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
      // 요청 기록에는 방법, 경로와 보낸 주소만 적는다. 헤더와 본문은 적지 않고, 주소의 질의 값도 뺀다.
      // 로그인 콜백의 일회용 코드와 올리는 파일의 이름이 질의 값으로 온다.
      serializers: { req: requestForLog },
      ...(deps.logStream === undefined ? {} : { stream: deps.logStream }),
    },
    // 제어 JSON의 상한(256 KiB). 파일은 별도 경로로 받는다.
    bodyLimit: 256 * 1024,
    trustProxy: config.trustProxy,
    // 정의하지 않은 필드는 조용히 지우지 않고 거절하며, 값의 형식을 임의로 바꿔 받지 않는다.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });
  // 공개 주소가 https일 때만 보낸다. 쿠키의 Secure 속성과 같은 기준이다(sessionCookies). 개발과 시험의 http 주소에서는 보내지 않는다.
  const strictTransport = config.publicUrl.protocol === 'https:';
  app.decorate('oidc', deps.oidc);
  await app.register(cookie);
  // 같은 주소에서 오는 요청 수를 제한한다. 프록시 뒤에서는 MANDU_TRUST_PROXY를 켜야 사용자별로 센다.
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.perMinute,
    timeWindow: 60_000,
    errorResponseBuilder: (_request, context) => rateLimited(Math.max(1, Math.ceil(context.ttl / 1000))),
  });

  // 상태를 바꾸는 요청은 Mandu 화면에서 보낸 것만 받는다. 쿠키가 자동으로 실리는 다른 사이트의 요청을 막는다.
  // 워커 주소는 이 확인에서 뺀다. 그 주소는 쿠키를 읽지 않고 Authorization 헤더의 토큰으로만 인증하는데,
  // 토큰은 브라우저가 자동으로 실어 보내지 않으므로 출처 확인으로 막을 것이 없다. 부르는 쪽(MCP 프로세스)은 Origin을 보내지 않는다.
  // CORS는 열지 않는다. 다른 사이트의 화면은 Authorization 헤더를 붙인 요청을 보낼 수 없다.
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    // 요청이 보낸 주소가 아니라, 토큰 인증의 범위 안에 등록한 경로에 붙는 표시로 판단한다(worker/routes.ts).
    if (request.routeOptions.config.tokenAuth === true) return;
    // 등록 경로는 쿠키도 토큰도 읽지 않고 일회용 등록 코드로만 인증한다. 브라우저가 부를 경로가 아니므로 Origin이 실려 오면 거절한다.
    // 다른 사이트의 화면이 사용자가 가진 코드를 대신 보내게 하는 길을 닫는다. Mandu 화면의 출처라도 받지 않는다.
    if (request.routeOptions.config.codeAuth === true) {
      if (request.headers.origin !== undefined) throw forbidden();
      return;
    }
    if (request.headers.origin !== config.publicUrl.origin) throw forbidden();
  });

  // 거절한 요청(로그인 안 함, 권한 없음, 요청 수 초과)을 한 번에 찾을 수 있게 같은 표시(security: 'denied')로 남긴다.
  // 누구의 요청인지는 로그인을 확인한 요청의 기록에 붙는다(currentUser). 쿠키, 본문과 질의 값은 적지 않는다.
  app.addHook('onResponse', async (request, reply) => {
    const reason = DENIED[reply.statusCode];
    if (reason === undefined) return;
    request.log.warn(
      { security: 'denied', reason, statusCode: reply.statusCode, method: request.method, path: pathOnly(request.url), route: request.routeOptions.url ?? null },
      'request denied',
    );
  });

  app.addHook('onSend', async (_request, reply) => {
    // 응답 쪽 기록(요청 끝)도 요청과 같은 기록기를 쓰게 한다. 로그인을 확인하며 붙인 사용자가 거기에도 남는다.
    reply.log = _request.log;
    // 이름에 내용 지문이 든 화면 파일만 저장을 허용하고(아래에서 지정) 나머지는 저장하지 않게 한다.
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    // 같은 출처의 파일만 불러오고, 다른 사이트가 이 화면을 프레임에 넣지 못하게 한다.
    // 경로가 더 엄한 정책을 정했으면(올린 파일을 내려 줄 때) 그대로 둔다.
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', _request.url.startsWith(DOCS_PATH) ? DOCS_CONTENT_SECURITY_POLICY : CONTENT_SECURITY_POLICY);
    }
    reply.header('x-frame-options', 'DENY');
    if (strictTransport) reply.header('strict-transport-security', STRICT_TRANSPORT_SECURITY);
  });

  // API 문서. 경로마다 적어 둔 스키마에서 만들므로 코드와 어긋나지 않는다. 경로를 등록하기 전에 붙여야 한다.
  if (config.apiDocs) {
    await app.register(swagger, {
      openapi: {
        openapi: '3.0.3',
        info: {
          title: 'Mandu API',
          description:
            '/api/v1의 쓰기 요청은 Mandu 화면에서 보낸 것만 받는다(같은 출처). 로그인은 세션 쿠키로 확인한다. /worker/v1은 AI 팀원이 쓰는 주소이고 Authorization 헤더의 AI 팀원 토큰으로만 인증한다. 새 서버를 붙이는 POST /worker/v1/enrollments만 일회용 등록 코드로 인증한다.',
          version: '1',
        },
        tags: ['로그인', '프로젝트', '초대', '업무', '문서', 'AI 팀원의 서버', 'AI 팀원(워커 주소)'].map((name) => ({ name })),
      },
      transform: ({ schema, url }) => {
        const tag = DOC_TAGS.find(([pattern]) => pattern.test(url))?.[1];
        return { schema: tag === undefined ? schema : { ...schema, tags: [tag] }, url };
      },
    });
    await app.register(swaggerUi, {
      routePrefix: DOCS_PATH,
      // API의 구조가 밖으로 드러나지 않게, 로그인한 사람에게만 보여 준다.
      uiHooks: {
        onRequest: async (request) => {
          await requireUser(deps.pool, config, request);
        },
      },
      uiConfig: { docExpansion: 'list', deepLinking: true },
    });
  }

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
  registerPersonas(app, deps);
  registerDeletionRoutes(app, deps);
  registerGithubRoutes(app, deps);
  if (deps.github) app.addHook('onClose', deps.github.start(deps.pool));
  registerInvitationRoutes(app, deps);
  await registerTaskRoutes(app, deps);
  registerDecisionRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerDecisionRequestRoutes(app, deps);
  registerDocumentRoutes(app, deps);
  registerActivityRoutes(app, deps);
  if (config.mockRuns) registerMockRoutes(app, deps);
  registerDashboardRoutes(app, deps);
  registerAgentRoutes(app, deps);
  await registerWorkerRoutes(app, deps);
  await registerEnrollmentRoute(app, deps);

  // 묶은 `mandu` 명령. 둘째 서버가 저장소 없이 받아 쓴다. 비밀이 없는 파일이라 로그인 없이 준다. 전역 요청 수 제한은 그대로 걸린다.
  // 받은 쪽은 SHA-256 파일과 견줘 제 파일이 서버의 것과 같은지 확인한다(mandu status).
  const { cliDir } = config;
  if (cliDir !== undefined) {
    for (const [name, type] of CLI_FILES) {
      app.get(`/cli/${name}`, { schema: { hide: true } }, async (_request, reply) => reply.header('content-type', type).send(await readFile(join(cliDir, name))));
    }
  }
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
  if (code === 'MD410') return new HttpError(409, 'lease_lost', 'Lease no longer valid');
  if (code === 'MD411') return new HttpError(409, 'stopped', 'Run stopped');
  if (code === 'MD409') return versionConflict();
  if (code === 'MD400') return invalidRequest((error as { message?: string }).message);
  // 글자로 저장할 수 없는 값(NUL 등)은 요청 쪽 잘못이다.
  // 짝이 맞지 않는 글자 조각이나 범위를 벗어난 숫자도 요청 쪽 잘못이다.
  if (code === '22021' || code === '22P05' || code === '22P02' || code === '22003') return invalidRequest();
  return error;
}
