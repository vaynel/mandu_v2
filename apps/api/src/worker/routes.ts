import { registerPersonaWorker } from '../projects/personas.js';
import { applyChange, inspectionInput, inspectionsOf, inspectionsSchema, verifyChange } from '../github/inspections.js';
import { pullsSchema, registerPullWrite } from '../github/routes.js';
import type { Github } from '../github/service.js';
import { enrollmentCodeHash, parseTokenHash, type Pool, redeemAgentEnrollment, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DECISION_LIMIT, decisionGroupSchema } from '../decisions/routes.js';
import { decisionAnswerSchema, decisionParams } from '../decisions/requests.js';
import { invalidRequest, rateLimited, unauthenticated } from '../errors.js';
import { type Outcome, runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { kindSchema, myProjects, personSchema as person, projectParams, projectSummarySchema, wrap } from '../projects/routes.js';
import { MAX_FILE_BYTES } from '../tasks/files.js';
import {
  acceptImagesOnly,
  attachTaskFile,
  cardSchema,
  type Detail,
  detailOf,
  detailSchema,
  fields,
  fileStoreOf,
  requestable,
  requestParams,
  taskParams,
  type TaskRouteDeps,
  uploadSchema,
} from '../tasks/routes.js';
import { progressSchema, taskWorkOf } from '../activity/routes.js';
import { registerMockWorker } from '../mock-runs.js';
import { registerWorkerActivityRoutes, sessionsSchema } from './activity.js';
import { documentAnsweredSchema, documentAskedSchema, guidanceOf, guidanceSchema, registerWorkerDocumentRoutes } from './documents.js';
import { agentOf, authenticateAgent, tokenHashOf } from './auth.js';

/* 워커 주소(/worker/v1). AI 팀원이 토큰으로 쓰는 업무 경로다. `mandu mcp`의 도구가 이 경로를 부른다.
   - 인증은 Authorization 헤더의 AI 팀원 토큰뿐이다. 쿠키는 읽지 않는다. 반대로 /api/v1은 토큰을 받지 않는다. 두 길은 섞이지 않는다.
   - 하나만 예외다. 새 서버를 붙이는 등록 경로(POST /worker/v1/enrollments)는 아직 토큰이 없어 일회용 등록 코드로 인증한다.
     이 경로는 토큰 범위 밖의 따로 둔 범위에 혼자 등록한다(registerEnrollmentRoute). 코드를 만드는 경로는 워커 주소에 없다(사람의 세션으로만 만든다).
   - 여기 등록한 경로가 AI가 닿을 수 있는 전부다(허용 목록). 결정 요청의 답변, 문서 변경 요청의 승인, 반려, 삭제, 보류, 취소, 초대와 구성원을 바꾸는 경로는 두지 않는다. 구성원은 목록만 읽는다.
   - 허용 여부는 /api/v1과 같은 DB 함수가 판단한다. 여기서는 형식을 확인해 넘길 뿐이고 역할을 비교하지 않는다.
   - 사람이 적은 글(제목, 목표, 결과, 요청의 글)은 그대로 준다. 자료임을 표시해 모델에 넘기는 것은 MCP 쪽이 한다. */

declare module 'fastify' {
  interface FastifyContextConfig {
    /** 토큰으로만 인증하는 경로(워커 주소). 이 표시가 있는 경로만 출처 확인에서 빠진다. 쿠키를 읽는 경로에는 붙이지 않는다. */
    tokenAuth?: boolean;
    /** 일회용 등록 코드로만 인증하는 경로(등록 경로 하나). 쿠키와 토큰을 읽지 않는다. Origin 헤더가 있으면 거절한다. */
    codeAuth?: boolean;
  }
}

const WORKER_PREFIX = '/worker/v1/';
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** 업무 맥락에 싣는 이력의 기본 건수. 더 보려면 history로 100건까지 요청한다. */
const HISTORY_DEFAULT = 10;
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
// 질의 값을 받지 않는 경로. 토큰을 주소에 실어 보내는 것 같은 실수를 조용히 받아 주지 않는다.
const noQuery = { type: 'object', additionalProperties: false, properties: {} } as const;
const count = (max: number) => ({ type: 'string', pattern: max >= 100 ? '^(0|[1-9][0-9]?|100)$' : '^(0|[1-9]|[1-4][0-9]|50)$' });

const accountSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName', 'kind', 'managedBy'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    kind: kindSchema,
    // 이 AI 팀원을 책임지는 사람. 이름만 싣는다.
    managedBy: nullable({ type: 'object', additionalProperties: false, required: ['displayName'], properties: { displayName: { type: 'string' } } }),
  },
} as const;

// 이 토큰이 묶인 서버. 번호와 책임지는 사람이 정한 이름만 싣는다.
const deviceRef = { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } as const;

/** 등록 경로의 주소. 따로 둔 범위에는 이 경로 하나만 등록할 수 있다. */
const ENROLL_PATH = '/worker/v1/enrollments';
// 서버가 스스로 알려 주는 호스트 이름과 명령의 버전. 보여 주는 데만 쓰는 값이다. 제어 문자는 받지 않는다.
const enrollBody = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'tokenHash'],
  properties: {
    code: { type: 'string', pattern: '^mandu_enr_[A-Za-z0-9_-]{43}$' },
    // 그 서버가 만든 토큰의 SHA-256 지문(base64url). 토큰의 원문은 받지 않는다.
    tokenHash: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
    host: { type: 'string', maxLength: 100, pattern: '^[^\\u0000-\\u001f\\u007f]*$' },
    clientVersion: { type: 'string', maxLength: 40, pattern: '^[0-9A-Za-z.+-]*$' },
  },
} as const;
const enrolledSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['device', 'account', 'expiresAt'],
  properties: {
    device: deviceRef,
    account: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'displayName', 'managedBy'],
      properties: {
        id: { type: 'string' },
        displayName: { type: 'string' },
        managedBy: { type: 'object', additionalProperties: false, required: ['displayName'], properties: { displayName: { type: 'string' } } },
      },
    },
    // 새 토큰이 끝나는 때.
    expiresAt: { type: 'string' },
  },
} as const;

/**
 * 등록 경로. 새 서버의 `mandu enroll`이 일회용 등록 코드와 그 서버가 만든 토큰의 지문을 보내 서버 행과 토큰 행을 얻는다.
 * - 토큰 범위(registerWorkerRoutes) 밖의 따로 둔 범위다. 이 범위에는 이 경로 하나만 등록할 수 있다.
 * - 쿠키와 Authorization 헤더를 읽지 않는다. 브라우저가 부를 경로가 아니므로 Origin 헤더가 있으면 거절한다(app.ts).
 * - 인증 전의 경로라 보낸 주소로 요청 수를 세고 낮게 둔다. 코드는 256비트라 맞힐 수 없지만 DB 조회를 퍼붓지 못하게 한다.
 * - 사용자 범위가 없어 runOperation을 쓰지 않는다. 코드와 토큰 지문의 짝이 재전송 처리를 대신한다(같은 짝이 다시 오면 같은 결과).
 * - 실패는 사유를 가리지 않고 같은 401이다. 응답에 코드, 토큰, 지문을 싣지 않는다.
 */
export async function registerEnrollmentRoute(app: FastifyInstance, deps: { config: TaskRouteDeps['config']; pool: Pool }): Promise<void> {
  const { config, pool } = deps;
  await app.register(async (enroll) => {
    enroll.addHook('onRoute', (route) => {
      if (route.url !== ENROLL_PATH || route.method !== 'POST') throw new Error(`Only POST ${ENROLL_PATH} can be registered in the enrollment scope: ${route.url}`);
      route.config = { ...route.config, codeAuth: true };
    });
    enroll.post<{ Body: { code: string; tokenHash: string; host?: string; clientVersion?: string } }>(
      ENROLL_PATH,
      {
        config: { rateLimit: { max: config.rateLimit.enrollPerMinute, timeWindow: 60_000 } },
        schema: { querystring: noQuery, body: enrollBody, response: { 201: enrolledSchema } },
      },
      async (request, reply) => {
        const { code, tokenHash, host, clientVersion } = request.body;
        const codeHash = enrollmentCodeHash(code);
        const hash = parseTokenHash(tokenHash);
        const enrolled = codeHash === null || hash === null ? null : await redeemAgentEnrollment(pool, codeHash, hash, host ?? '', clientVersion ?? '');
        if (enrolled === null) throw unauthenticated();
        // 누구의 어느 서버가 붙었는지 남긴다. 공개 id만 적고 코드, 토큰, 지문, 이름은 적지 않는다.
        request.log = request.log.child({ user: enrolled.accountId, device: enrolled.deviceId, via: 'enrollment-code' });
        request.log.info({ security: 'enrolled' }, 'device enrolled');
        return reply.code(201).send({
          device: { id: enrolled.deviceId, name: enrolled.deviceName },
          account: { id: enrolled.accountId, displayName: enrolled.displayName, managedBy: { displayName: enrolled.managerName } },
          expiresAt: enrolled.expiresAt.toISOString(),
        });
      },
    );
  });
}

// 프로젝트의 구성원. 업무를 누구에게 할당할지 고르는 데 필요한 것만 싣는다. AI 팀원을 책임지는 사람은 싣지 않는다.
const memberSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...person.required, 'role', 'isMe'],
  properties: { ...person.properties, role: { enum: ['owner', 'admin', 'member'] }, isMe: { type: 'boolean' } },
} as const;

// 쪽을 나눈 업무 목록. 전체 건수와 다음 쪽의 시작을 함께 알린다.
const taskPageSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks', 'total', 'limit', 'offset', 'hasMore', 'nextOffset'],
  properties: {
    tasks: { type: 'array', maxItems: 50, items: cardSchema },
    total: { type: 'integer' },
    limit: { type: 'integer' },
    offset: { type: 'integer' },
    hasMore: { type: 'boolean' },
    nextOffset: nullable({ type: 'integer' }),
  },
} as const;

const projectRef = { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } as const;
const taskRef = { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } } as const;
const stepRef = { type: 'object', additionalProperties: false, required: ['key', 'label'], properties: { key: { type: 'string' }, label: { type: 'string' } } } as const;
const group = (item: object) => ({
  type: 'object',
  additionalProperties: false,
  required: ['total', 'items'],
  properties: { total: { type: 'integer' }, items: { type: 'array', maxItems: 50, items: item } },
});

const waitingSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['review', 'request', 'sent', 'submitted', 'answered', 'reviewed', 'asked', 'decided', 'documentAsked', 'documentAnswered'],
  properties: {
    // 내 결정함과 같은 세 묶음: 내가 통과시키거나 되돌릴 수 있는 리뷰, 내가 승인할 수 있는 수정 요청, 내가 올려 답을 기다리는 요청.
    review: decisionGroupSchema,
    request: decisionGroupSchema,
    sent: decisionGroupSchema,
    // 내가 판단 단계로 넘겨 남의 판단을 기다리는 업무.
    submitted: group({
      type: 'object',
      additionalProperties: false,
      required: ['project', 'task', 'step', 'owner', 'onHold', 'at'],
      properties: { project: projectRef, task: taskRef, step: stepRef, owner: nullable(person), onHold: { type: 'boolean' }, at: { type: 'string' } },
    }),
    // 내가 올린 수정 요청 가운데 최근 7일에 답이 온 것. 결정한 사람이 남긴 글을 함께 싣는다.
    answered: group({
      type: 'object',
      additionalProperties: false,
      required: ['id', 'project', 'task', 'state', 'by', 'note', 'at'],
      properties: {
        id: { type: 'string' },
        project: projectRef,
        task: taskRef,
        state: { enum: ['approved', 'rejected'] },
        by: nullable(person),
        note: nullable({ type: 'string' }),
        at: { type: 'string' },
      },
    }),
    // 내가 맡았거나 만든 업무의 판단 단계를 최근 7일에 남이 통과시키거나 되돌린 것.
    reviewed: group({
      type: 'object',
      additionalProperties: false,
      required: ['project', 'task', 'outcome', 'step', 'by', 'at'],
      properties: { project: projectRef, task: taskRef, outcome: { enum: ['passed', 'returned'] }, step: nullable(stepRef), by: nullable(person), at: { type: 'string' } },
    }),
    // 내가 올린, 아직 끝나지 않은 결정 요청. state가 clarify이면 사람이 설명을 더 청한 것이고 ask가 그 글이다.
    asked: group({
      type: 'object',
      additionalProperties: false,
      required: ['id', 'project', 'task', 'question', 'state', 'blocking', 'dueAt', 'ask', 'at'],
      properties: {
        id: { type: 'string' },
        project: projectRef,
        task: taskRef,
        question: { type: 'string' },
        state: { enum: ['open', 'clarify'] },
        blocking: { type: 'boolean' },
        dueAt: nullable({ type: 'string' }),
        ask: nullable({ type: 'string' }),
        at: { type: 'string' },
      },
    }),
    // 책임지는 사람의 답이 온 결정 요청. 끝나지 않은 업무의 것은 모두, 끝난 업무의 것은 최근 7일.
    decided: group({
      type: 'object',
      additionalProperties: false,
      required: ['id', 'project', 'task', 'question', 'answer'],
      properties: { id: { type: 'string' }, project: projectRef, task: taskRef, question: { type: 'string' }, answer: decisionAnswerSchema },
    }),
    // 내가 올린 문서 변경 요청: 답을 기다리는 것과, 최근 7일에 승인되거나 반려된 것.
    documentAsked: group(documentAskedSchema),
    documentAnswered: group(documentAnsweredSchema),
  },
} as const;

/** 새로 만든 것의 식별자와 업무 상세를 함께 돌려주는 응답. */
const createdSchema = (id: string) => ({ type: 'object', additionalProperties: false, required: ['task', id], properties: { task: detailSchema, [id]: { type: 'string' } } });

/** 업무 상세의 이력을 최근 것부터 정한 건수로 줄인다. 한 번의 응답이 모델의 맥락을 채우지 않게 한다. */
function shorten(detail: Detail, history: number = HISTORY_DEFAULT): Detail {
  return Array.isArray(detail.history) ? { ...detail, history: detail.history.slice(0, history) } : detail;
}

export async function registerWorkerRoutes(app: FastifyInstance, deps: TaskRouteDeps & { github?: Github }): Promise<void> {
  const { config, pool } = deps;
  const store = fileStoreOf(deps);

  await app.register(async (worker) => {
    // 토큰을 확인한 뒤에는 보낸 주소가 아니라 AI 팀원 계정으로 요청 수를 센다. 쓰기는 더 낮은 한도를 따로 센다.
    // 토큰을 확인하기 전의 요청(틀린 토큰 포함)은 앱 전체의 주소 기준 제한에 걸린다(app.ts).
    const key = (request: FastifyRequest) => `agent:${agentOf(request).id}`;
    const allRequests = worker.createRateLimit({ max: config.rateLimit.workerPerMinute, timeWindow: 60_000, keyGenerator: key });
    const writeRequests = worker.createRateLimit({ max: config.rateLimit.workerWritePerMinute, timeWindow: 60_000, keyGenerator: key });
    // 훅의 신호는 도구와 따로 센다. 활동 신호가 많아도 도구의 읽기와 쓰기가 막히지 않고, 신호도 이 한도를 넘지 못한다.
    const signalRequests = worker.createRateLimit({ max: config.rateLimit.workerSignalPerMinute, timeWindow: 60_000, keyGenerator: key });

    // 이 범위에 등록하는 경로에만 "토큰으로만 인증함" 표시를 붙인다. 출처 확인의 예외(app.ts)는 이 표시를 보므로,
    // 아래의 토큰 확인을 지나지 않는 경로가 예외를 얻는 일이 없다. 워커 주소가 아닌 경로를 이 범위에 등록하면 시작하지 않는다.
    worker.addHook('onRoute', (route) => {
      if (!route.url.startsWith(WORKER_PREFIX)) throw new Error(`Only ${WORKER_PREFIX} routes can be registered in the worker scope: ${route.url}`);
      route.config = { ...route.config, tokenAuth: true };
    });

    // 본문을 읽기 전에 토큰을 확인한다. 인증하지 않은 요청의 본문(그림은 5MB까지)을 메모리로 읽지 않는다.
    // 이 범위에 등록한 모든 경로에 걸리므로 새 경로가 인증을 빠뜨릴 수 없다.
    worker.addHook('preParsing', async (request, reply, payload) => {
      await authenticateAgent(pool, request);
      const limits = request.routeOptions.config.hookSignal === true ? [signalRequests] : READ_METHODS.has(request.method) ? [allRequests] : [allRequests, writeRequests];
      for (const limit of limits) {
        const result = await limit(request);
        if (!result.isAllowed && result.isExceeded) {
          const seconds = Math.max(1, result.ttlInSeconds);
          void reply.header('retry-after', seconds);
          throw rateLimited(seconds);
        }
      }
      return payload;
    });

    // 범위에 거는 계정과 서버는 토큰 인증이 찾은 값뿐이다. 요청의 주소나 본문에서 온 값을 쓰지 않는다.
    const who = (request: FastifyRequest) => {
      const agent = agentOf(request);
      return { userId: agent.id, deviceId: agent.deviceId, channel: 'worker' as const };
    };
    const read = <T>(request: FastifyRequest, run: (tx: Transaction) => Promise<T>): Promise<T> => withScope(pool, who(request), run);

    /**
     * 워커 주소의 모든 쓰기가 지나는 한 곳(훅의 신호만 예외. worker/activity.ts). /api/v1과 같은 쓰기 규약(요청 번호, 예상 버전, 재전송 처리)을 쓴다.
     * 실행권과 업무 연결의 확인은 아직 없다. 넣을 때 여기에 넣는다. 지금은 업무 버전의 대조(version_conflict)가 그 자리를 대신한다.
     */
    const write = <P>(request: FastifyRequest, action: string, target: unknown, body: WriteBody<P>, run: (tx: Transaction) => Promise<Outcome>): Promise<Outcome> =>
      withScope(pool, { ...who(request), access: 'write' }, (tx) => runOperation(tx, body.update, action, target, body.params, () => run(tx)));

    // 내 계정과 이 계정을 책임지는 사람, 그리고 이 토큰이 묶인 서버.
    worker.get(
      '/worker/v1/me',
      {
        schema: {
          querystring: noQuery,
          response: { 200: { type: 'object', additionalProperties: false, required: ['account', 'device'], properties: { account: accountSchema, device: deviceRef, progressHandoff: { type: 'boolean' } } } },
        },
      },
      async (request) => {
        const agent = agentOf(request);
        const account = await read(request, async (tx) => (await tx.query<{ account: unknown }>('select mandu.my_account() as account')).rows[0]!.account);
        return { account, progressHandoff: true, device: { id: agent.devicePublicId, name: agent.deviceName } };
      },
    );

    // 이 토큰이 묶인 서버와 토큰이 끝나는 때. `mandu status`가 보여 준다. 인증이 방금 DB에서 읽은 값이라 다시 조회하지 않는다.
    worker.get(
      '/worker/v1/device',
      {
        schema: {
          querystring: noQuery,
          response: {
            200: wrap('device', {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'name', 'tokenExpiresAt'],
              properties: { id: { type: 'string' }, name: { type: 'string' }, tokenExpiresAt: { type: 'string' } },
            }),
          },
        },
      },
      async (request) => {
        const agent = agentOf(request);
        return { device: { id: agent.devicePublicId, name: agent.deviceName, tokenExpiresAt: agent.tokenExpiresAt.toISOString() } };
      },
    );

    // 토큰의 교체 발급. `mandu mcp`가 만료가 가까워지면 그 서버에서 다음 토큰을 만들어 지문만 보낸다. 토큰의 원문은 받지 않는다.
    // 다음 토큰을 처음 쓰는 순간 옛 토큰이 끝난다. 그 전에는 옛 토큰이 살아 있어, 응답을 잃어도 옛 토큰으로 다시 시도할 수 있다.
    // 어느 서버의 어느 토큰을 바꾸는지는 인증이 찾은 값으로만 정해진다. 본문으로는 다음 토큰의 지문만 받는다.
    // 응답에 비밀이 없어 다른 쓰기와 같은 규약(요청 번호)을 쓴다. 같은 번호의 재전송은 저장한 결과를 돌려준다.
    worker.post<{ Body: WriteBody<{ tokenHash: string }> }>(
      '/worker/v1/device/token',
      {
        schema: {
          querystring: noQuery,
          body: writeBody('create', { required: ['tokenHash'], properties: { tokenHash: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } } }),
          response: {
            201: wrap('token', { type: 'object', additionalProperties: false, required: ['expiresAt'], properties: { expiresAt: { type: 'string' } } }),
          },
        },
      },
      async (request, reply) => {
        const agent = agentOf(request);
        const next = parseTokenHash(request.body.params.tokenHash);
        if (next === null) throw invalidRequest();
        const outcome = await write(request, 'rotate_agent_token', agent.devicePublicId, request.body, async (tx) => {
          const { rows } = await tx.query<{ token: { expiresAt: string } }>('select mandu.rotate_agent_token($1, $2) as token', [tokenHashOf(request), next]);
          return { status: 201, body: { token: rows[0]!.token } };
        });
        // 어느 서버의 토큰이 바뀌었는지는 요청 기록의 user와 device에 있다. 토큰과 지문은 적지 않는다.
        request.log.info({ security: 'token_rotated' }, 'device token rotated');
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 내가 구성원인 프로젝트.
    worker.get('/worker/v1/projects', { schema: { querystring: noQuery, response: { 200: wrap('projects', { type: 'array', items: projectSummarySchema }) } } }, async (request) => {
      return { projects: await read(request, myProjects) };
    });

    // 한 프로젝트의 구성원. 구성원이 아니면 DB 함수가 없는 프로젝트와 같은 답으로 거절한다.
    worker.get(
      '/worker/v1/projects/:project/members',
      { schema: { params: projectParams, querystring: noQuery, response: { 200: wrap('members', { type: 'array', items: memberSchema }) } } },
      async (request) => {
        const { project } = request.params as { project: string };
        const me = agentOf(request).publicId;
        const members = await read(request, async (tx) => {
          const { rows } = await tx.query<{ members: Array<{ id: string; displayName: string; kind: string; role: string }> }>('select mandu.project_members($1) as members', [project]);
          return rows[0]!.members;
        });
        return { members: members.map(({ id, displayName, kind, role }) => ({ id, displayName, kind, role, isMe: id === me })) };
      },
    );

    // 한 프로젝트의 업무. 내가 맡은 것만 보기가 기본이다. 한 번에 많아야 50건.
    worker.get(
      '/worker/v1/projects/:project/tasks',
      {
        schema: {
          params: projectParams,
          querystring: {
            type: 'object',
            additionalProperties: false,
            properties: {
              scope: { enum: ['mine', 'all'] },
              status: { enum: ['todo', 'active', 'review', 'done', 'canceled'] },
              query: { type: 'string', minLength: 1, maxLength: 200 },
              limit: count(50),
              offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})$' },
            },
          },
          response: { 200: taskPageSchema },
        },
      },
      async (request) => {
        const { project } = request.params as { project: string };
        const query = request.query as { scope?: string; status?: string; query?: string; limit?: string; offset?: string };
        const page = await read(request, async (tx) => {
          const { rows } = await tx.query<{ page: { total: number; limit: number; offset: number; items: unknown[] } }>(
            'select mandu.project_task_page($1, $2, $3, $4, $5, $6) as page',
            [project, query.scope !== 'all', query.status ?? null, query.query ?? null, query.limit === undefined ? null : Number(query.limit), Number(query.offset ?? '0')],
          );
          return rows[0]!.page;
        });
        const next = page.offset + page.items.length;
        const hasMore = next < page.total;
        return { tasks: page.items, total: page.total, limit: page.limit, offset: page.offset, hasMore, nextOffset: hasMore ? next : null };
      },
    );

    // 업무 하나의 맥락과, 이 프로젝트에서 지킬 규칙(전체 내용), 결정 기록, 참고 문서의 제목. 규칙만 빠진 응답이 나가지 않게 한 트랜잭션에서 함께 읽는다.
    // progress는 AI가 남긴 가장 최근의 진행 상황이다. 이어받는 AI가 어디까지 됐는지 읽는다.
    // 업무의 것은 목표, 완료 조건, 결과, 흐름과 지금 단계, 이어진 업무, 수정 요청, 최근 이력, 붙은 그림, 내가 할 수 있는 것.
    worker.get(
      '/worker/v1/tasks/:task',
      {
        schema: {
          params: taskParams,
          querystring: { type: 'object', additionalProperties: false, properties: { history: count(100) } },
          response: { 200: { type: 'object', additionalProperties: false, required: ['task', 'guidance', 'progress', 'sessions'], properties: { task: { ...detailSchema, properties: { ...detailSchema.properties, canAddSubtask: { type: 'boolean' }, pulls: pullsSchema, inspections: inspectionsSchema } }, guidance: guidanceSchema, progress: nullable(progressSchema), sessions: sessionsSchema } } },
        },
      },
      async (request) => {
        const { task } = request.params as { task: string };
        const { history } = request.query as { history?: string };
        return read(request, async (tx) => {
          const detail = await detailOf(tx, task);
          if (deps.github) {
            detail.pulls = await deps.github.view(tx, task);
            detail.inspections = await inspectionsOf(tx, task, deps.github);
          }
          const work = await taskWorkOf(tx, task);
          const sessions = work.sessions.filter((item) => item.state !== 'ended').map(({ state, activeAt, device, agent, sameSource }) => ({
            state, activeAt, device, agent: agent?.displayName ?? null, sameSource,
          }));
          return { task: shorten(detail, history === undefined ? HISTORY_DEFAULT : Number(history)), guidance: await guidanceOf(tx, detail.projectId), progress: work.progress, sessions };
        });
      },
    );

    // 내가 기다리는 것과 내 차례인 것.
    worker.get(
      '/worker/v1/waiting',
      { schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: count(50) } }, response: { 200: wrap('waiting', waitingSchema) } } },
      async (request) => {
        const limit = Number((request.query as { limit?: string }).limit ?? '30');
        const waiting = await read(request, async (tx) => {
          const { rows } = await tx.query<{ decisions: Record<string, unknown>; waiting: object }>('select mandu.my_decisions($1) as decisions, mandu.my_waiting($2) as waiting', [
            Math.min(limit, DECISION_LIMIT),
            limit,
          ]);
          // 결정 요청에 답하고 문서 변경 요청을 승인하는 묶음은 사람의 것이다. AI 팀원에게는 언제나 비어 있으므로 싣지 않는다.
          const { decision: _decision, document: _document, ...mine } = rows[0]!.decisions;
          return { ...mine, ...rows[0]!.waiting };
        });
        return { waiting };
      },
    );

    // 업무 등록. 할 일 상태로 생긴다.
    worker.post<{ Body: WriteBody<Record<string, unknown>> }>(
      '/worker/v1/projects/:project/tasks',
      {
        schema: {
          params: projectParams,
          body: writeBody('create', { required: ['title'], properties: { ...fields, parentId: { type: 'string', pattern: UUID } } }),
          response: { 201: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const { project } = request.params as { project: string };
        const outcome = await write(request, 'create_task', project, request.body, async (tx) => {
          const created = await tx.query<{ id: string }>('select mandu.create_task($1, $2) as id', [project, JSON.stringify(request.body.params)]);
          return { status: 201, body: { task: shorten(await detailOf(tx, created.rows[0]!.id)) }, project };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 내 업무 고치기, 시작(status), 작업 결과 적기(result), 다음 단계로 넘기기와 남의 리뷰 통과(step: next), 되돌리기(step: back).
    // 칸반의 순서 바꾸기와 리뷰 필수 여부는 받지 않는다.
    const { reviewRequired: _reviewRequired, docsRequired: _docsRequired, ...editable } = fields;
    worker.patch<{ Body: WriteBody<Record<string, unknown>> }>(
      '/worker/v1/tasks/:task',
      {
        schema: {
          params: taskParams,
          body: {
            ...writeBody('change'),
            properties: {
              ...writeBody('change').properties,
              params: {
                type: 'object',
                additionalProperties: false,
                minProperties: 1,
                properties: { ...editable, inspection: inspectionInput, status: { enum: ['todo', 'active'] }, step: { enum: ['next', 'back'] }, reviewerId: nullable({ type: 'string', pattern: UUID }) },
              },
            },
          },
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const { task } = request.params as { task: string };
        const verification = await verifyChange(pool, deps.github, (run) => read(request, run), task, request.body);
        const outcome = await write(request, 'update_task', task, request.body, async (tx) => {
          await applyChange(tx, task, request.body, verification);
          const detail = shorten(await detailOf(tx, task));
          return { status: 200, body: { task: detail }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 남의 업무에 수정 요청 올리기. 새로 만드는 요청이라 예상 버전은 0이다.
    worker.post<{ Body: WriteBody<{ changes: Record<string, unknown>; note?: string }> }>(
      '/worker/v1/tasks/:task/change-requests',
      {
        schema: {
          params: taskParams,
          body: writeBody('create', {
            required: ['changes'],
            properties: {
              changes: { type: 'object', additionalProperties: false, minProperties: 1, properties: requestable },
              note: { type: 'string', maxLength: 2000 },
            },
          }),
          response: { 201: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const { task } = request.params as { task: string };
        const { params } = request.body;
        const outcome = await write(request, 'request_task_change', task, request.body, async (tx) => {
          await tx.query('select mandu.request_task_change($1, $2, $3)', [task, JSON.stringify(params.changes), params.note ?? '']);
          const detail = shorten(await detailOf(tx, task));
          return { status: 201, body: { task: detail }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 내가 올린 요청 거두기와, 내 업무에 온 요청 승인. 반려하는 경로는 두지 않는다(반려는 사람이 한다).
    for (const [verb, sql] of [
      ['approve', 'select mandu.decide_task_change($1, true, $2) as task'],
      ['cancel', 'select mandu.cancel_task_change($1) as task'],
    ] as const) {
      worker.post<{ Body: WriteBody<{ note?: string }> }>(
        `/worker/v1/change-requests/:request/${verb}`,
        {
          schema: {
            params: requestParams,
            body: writeBody('create', verb === 'cancel' ? {} : { properties: { note: { type: 'string', maxLength: 2000 } } }),
            response: { 200: wrap('task', detailSchema) },
          },
        },
        async (request, reply) => {
          const { request: requestId } = request.params as { request: string };
          const outcome = await write(request, `${verb}_task_change`, requestId, request.body, async (tx) => {
            const { rows } = await tx.query<{ task: string }>(sql, verb === 'cancel' ? [requestId] : [requestId, request.body.params.note ?? '']);
            const detail = shorten(await detailOf(tx, rows[0]!.task));
            return { status: 200, body: { task: detail }, project: detail.projectId };
          });
          return reply.code(outcome.status).send(outcome.body);
        },
      );
    }

    // 결정 요청 올리기. 자기가 책임자인 진행 중 업무에만 된다. 답변하는 경로는 워커 주소에 없다(사람이 브라우저 세션으로만 답한다).
    worker.post<{ Body: WriteBody<Record<string, unknown>> }>(
      '/worker/v1/tasks/:task/decision-requests',
      {
        schema: {
          params: taskParams,
          querystring: noQuery,
          body: writeBody('create', {
            required: ['question', 'background', 'options', 'recommended', 'recommendReason', 'blocking'],
            properties: {
              question: { type: 'string', minLength: 1, maxLength: 300 },
              background: { type: 'string', minLength: 1, maxLength: 4000 },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 3,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['name', 'impact', 'reversible'],
                  properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, impact: { type: 'string', minLength: 1, maxLength: 500 }, reversible: { type: 'boolean' } },
                },
              },
              // 권장안의 순서(1부터).
              recommended: { type: 'integer', minimum: 1, maximum: 3 },
              recommendReason: { type: 'string', minLength: 1, maxLength: 1000 },
              blocking: { type: 'boolean' },
              dueAt: { type: 'string', format: 'date-time', maxLength: 29, description: '지금보다 늦고 90일 이내인 답변 기한. 초와 시차를 포함하거나 기한이 없으면 생략합니다.' },
            },
          }),
          response: { 201: createdSchema('decisionId') },
        },
      },
      async (request, reply) => {
        const { task } = request.params as { task: string };
        const outcome = await write(request, 'request_decision', task, request.body, async (tx) => {
          // 같은 쓰기 번호로 저장된 응답을 다시 받을 때는 기한이 지났어도 그대로 돌려준다.
          const { dueAt } = request.body.params;
          if (typeof dueAt === 'string') {
            const remaining = Date.parse(dueAt) - Date.now();
            if (!(remaining > 0 && remaining <= 90 * 86_400_000)) throw invalidRequest('decision.due_invalid');
          }
          const { rows } = await tx.query<{ id: string }>('select mandu.request_decision($1, $2) as id', [task, JSON.stringify(request.body.params)]);
          const detail = shorten(await detailOf(tx, task));
          return { status: 201, body: { task: detail, decisionId: rows[0]!.id }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 추가 설명을 요청받은 결정 요청에 글을 덧붙이고 다시 답변을 청하기. 요청의 상태(설명을 기다림)가 맞아야 받으므로 예상 버전은 0이다.
    worker.post<{ Body: WriteBody<{ text: string }> }>(
      '/worker/v1/decision-requests/:decision/explain',
      {
        schema: {
          params: decisionParams,
          querystring: noQuery,
          body: writeBody('create', { required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 4000 } } }),
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const { decision } = request.params as { decision: string };
        const outcome = await write(request, 'explain_decision', decision, request.body, async (tx) => {
          const { rows } = await tx.query<{ task: string }>('select mandu.explain_decision($1, $2) as task', [decision, request.body.params.text]);
          const detail = shorten(await detailOf(tx, rows[0]!.task));
          return { status: 200, body: { task: detail }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 답이 오기 전에 자기 결정 요청 거두기.
    worker.post<{ Body: WriteBody<Record<string, never>> }>(
      '/worker/v1/decision-requests/:decision/withdraw',
      { schema: { params: decisionParams, querystring: noQuery, body: writeBody('create'), response: { 200: wrap('task', detailSchema) } } },
      async (request, reply) => {
        const { decision } = request.params as { decision: string };
        const outcome = await write(request, 'withdraw_decision', decision, request.body, async (tx) => {
          const { rows } = await tx.query<{ task: string }>('select mandu.withdraw_decision($1) as task', [decision]);
          const detail = shorten(await detailOf(tx, rows[0]!.task));
          return { status: 200, body: { task: detail }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    // 스스로 정한 내용과 사유 기록하기. 답변이 필요 없고 누구의 처리할 것에도 들어가지 않는다.
    worker.post<{ Body: WriteBody<{ content: string; reason: string }> }>(
      '/worker/v1/tasks/:task/agent-decisions',
      {
        schema: {
          params: taskParams,
          querystring: noQuery,
          body: writeBody('create', {
            required: ['content', 'reason'],
            properties: { content: { type: 'string', minLength: 1, maxLength: 500 }, reason: { type: 'string', minLength: 1, maxLength: 1000 } },
          }),
          response: { 201: createdSchema('agentDecisionId') },
        },
      },
      async (request, reply) => {
        const { task } = request.params as { task: string };
        const { content, reason } = request.body.params;
        const outcome = await write(request, 'record_agent_decision', task, request.body, async (tx) => {
          const { rows } = await tx.query<{ id: string }>('select mandu.record_agent_decision($1, $2, $3) as id', [task, content, reason]);
          const detail = shorten(await detailOf(tx, task));
          return { status: 201, body: { task: detail, agentDecisionId: rows[0]!.id }, project: detail.projectId };
        });
        return reply.code(outcome.status).send(outcome.body);
      },
    );

    registerWorkerDocumentRoutes(worker, { read, write });
    registerPersonaWorker(worker, { read, write });
    registerPullWrite(worker, '/worker/v1', deps.github, { read, write });
    if (config.mockRuns) registerMockWorker(worker, pool, { read, write });
    registerWorkerActivityRoutes(worker, { read, write, signal: (request, run) => withScope(pool, { ...who(request), access: 'write' }, run) });

    // 작업 결과에 화면 그림 붙이기. 브라우저의 올리기 경로와 같은 검사를 같은 순서로 한다(권한 먼저, 실제 형식, 5MB).
    await worker.register(async (scope) => {
      acceptImagesOnly(scope);
      scope.post<{ Body: unknown; Querystring: { name: string } }>(
        '/worker/v1/tasks/:task/files',
        { bodyLimit: MAX_FILE_BYTES, schema: { ...uploadSchema, response: { 201: wrap('task', detailSchema) } } },
        async (request, reply) => {
          const detail = await attachTaskFile(pool, store, request, who(request));
          return reply.code(201).send({ task: shorten(detail) });
        },
      );
    });
  });
}
