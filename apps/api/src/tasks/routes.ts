import { applyChange, inspectionInput, opinionSchema, soloInput, verifyChange } from '../github/inspections.js';
import type { Github } from '../github/service.js';
import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { agentDecisionSchema, decisionSchema } from '../decisions/requests.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { HttpError, invalidRequest } from '../errors.js';
import { emptySchema, kindSchema, personSchema as person, projectParams, wrap } from '../projects/routes.js';
import { cleanName, createFileStore, type FileStore, IMAGE_TYPES, MAX_FILE_BYTES, sniffImage } from './files.js';

/* 업무. 허용 여부, 버전 대조와 상태 이동 규칙은 DB 함수가 판단하고, 여기서는 형식을 확인해 넘긴다. */

const STATUSES = ['todo', 'active', 'review', 'done', 'canceled'];
const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const date = { type: 'string', format: 'date' } as const;

const cardProperties = {
  id: { type: 'string' },
  title: { type: 'string' },
  status: { enum: STATUSES },
  priority: { enum: PRIORITIES },
  owner: nullable(person),
  reviewer: nullable(person),
  start: nullable(date),
  due: nullable(date),
  parentId: nullable({ type: 'string' }),
  reviewRequired: { type: 'boolean' },
  docsRequired: { type: 'boolean' },
  version: { type: 'integer' },
  closedAt: nullable({ type: 'string' }),
  steps: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['key', 'label', 'shape', 'backTo'],
      properties: { key: { type: 'string' }, label: { type: 'string' }, shape: { enum: ['step', 'gate'] }, backTo: nullable({ type: 'integer' }) },
    },
  },
  flowLocked: { type: 'integer' },
  stepPosition: nullable({ type: 'integer' }),
  canEdit: { type: 'boolean' },
  canAdvance: { type: 'boolean' },
  waitingOn: { type: 'integer' },
  onHold: { type: 'boolean' },
  openRequests: { type: 'integer' },
  // 작업이 멈춘 결정 요청의 답을 기다리는지.
  decisionPending: { type: 'boolean' },
  subtasks: {
    type: 'object',
    additionalProperties: false,
    required: ['total', 'open'],
    properties: { total: { type: 'integer' }, open: { type: 'integer' } },
  },
} as const;

// 이전 버전에서 저장된 쓰기 응답을 재전송할 때에는 도달 위치나 리뷰 지정 정보가 없다.
const requiredTaskFields = (properties: object) => Object.keys(properties).filter((key) => !['flowLocked', 'reviewer', 'reviewerOptions', 'currentReviewerOptions'].includes(key));

export const cardSchema = { type: 'object', additionalProperties: false, required: requiredTaskFields(cardProperties), properties: cardProperties } as const;

// 선행이나 후속으로 이어진 업무. 제목과 상태만 싣는다.
const linkedSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'title', 'status'],
  properties: { id: { type: 'string' }, title: { type: 'string' }, status: { enum: STATUSES } },
} as const;

const detailProperties = {
  ...cardProperties,
  currentReviewerOptions: { type: 'array', items: { type: 'string' } },
  reviewerOptions: { type: 'array', items: { type: 'string' } },
  projectId: { type: 'string' },
  goal: { type: 'string' },
  criteria: { type: 'string' },
  result: { type: 'string' },
  statusReason: nullable({ type: 'string' }),
  createdBy: nullable(person),
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
  parent: nullable({
    type: 'object',
    additionalProperties: false,
    required: ['id', 'title'],
    properties: { id: { type: 'string' }, title: { type: 'string' } },
  }),
  children: { type: 'array', items: cardSchema },
  predecessors: { type: 'array', items: linkedSchema },
  successors: { type: 'array', items: linkedSchema },
  hold: nullable({
    type: 'object',
    additionalProperties: false,
    required: ['reason', 'at', 'by', 'byKind'],
    properties: { reason: { type: 'string' }, at: { type: 'string' }, by: nullable({ type: 'string' }), byKind: nullable(kindSchema) },
  }),
  // 수정 이력. 항목마다 이전 값과 새 값을 싣는다. 값의 모양은 항목에 따라 다르다.
  history: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['version', 'at', 'by', 'byKind', 'requestedBy', 'requestedByKind', 'device', 'changes'],
      properties: {
        version: { type: 'integer' },
        at: { type: 'string' },
        by: nullable({ type: 'string' }),
        // 바꾼 사람이 사람인지 AI 팀원인지. AI가 통과시킨 리뷰가 사람이 한 것처럼 보이지 않게 한다.
        byKind: nullable(kindSchema),
        requestedBy: nullable({ type: 'string' }),
        requestedByKind: nullable(kindSchema),
        // AI 팀원이 워커 주소로 한 변경이면 그 요청을 보낸 서버의 이름. 책임지는 사람이 정한 이름만 싣고 호스트와 번호는 싣지 않는다.
        device: nullable({ type: 'string' }),
        changes: { type: 'object', additionalProperties: true },
      },
    },
  },
  changeRequests: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'state', 'note', 'changes', 'createdAt', 'ownerName', 'ownerKind', 'requestedBy', 'decidedBy', 'decidedByKind', 'decisionNote', 'decidedAt', 'canDecide', 'canReject', 'canCancel'],
      properties: {
        id: { type: 'string' },
        state: { enum: ['open', 'approved', 'rejected', 'canceled'] },
        note: { type: 'string' },
        changes: { type: 'object', additionalProperties: true },
        createdAt: { type: 'string' },
        ownerName: nullable({ type: 'string' }),
        ownerKind: nullable(kindSchema),
        requestedBy: nullable(person),
        decidedBy: nullable({ type: 'string' }),
        decidedByKind: nullable(kindSchema),
        decisionNote: nullable({ type: 'string' }),
        decidedAt: nullable({ type: 'string' }),
        // canDecide는 승인할 수 있는지, canReject는 반려할 수 있는지다. AI 팀원은 승인만 할 수 있다.
        canDecide: { type: 'boolean' },
        canReject: { type: 'boolean' },
        canCancel: { type: 'boolean' },
      },
    },
  },
  // AI 팀원의 결정 요청과, AI가 스스로 정한 사항.
  decisions: { type: 'array', items: decisionSchema },
  // 결정 요청의 전체 건수. decisions에는 30건까지만 싣는다.
  decisionTotal: { type: 'integer' },
  agentDecisions: { type: 'array', items: agentDecisionSchema },
  canRequest: { type: 'boolean' },
  // 작업 결과에 붙인 화면 그림.
  files: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'contentType', 'size', 'createdAt', 'uploadedBy', 'uploadedByKind', 'canRemove'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        contentType: { enum: IMAGE_TYPES },
        size: { type: 'integer' },
        createdAt: { type: 'string' },
        uploadedBy: nullable({ type: 'string' }),
        uploadedByKind: nullable(kindSchema),
        canRemove: { type: 'boolean' },
      },
    },
  },
  canAttach: { type: 'boolean' },
  canEdit: { type: 'boolean' },
  canManage: { type: 'boolean' },
} as const;

export const detailSchema = { type: 'object', additionalProperties: false, required: requiredTaskFields(detailProperties), properties: detailProperties } as const;

// 등록과 수정에서 함께 받는 항목.
export const fields = {
  title: { type: 'string', maxLength: 400 },
  goal: { type: 'string', maxLength: 10000 },
  criteria: { type: 'string', maxLength: 10000 },
  // 작업 결과. 바뀐 곳으로 가는 주소와 실제 데이터를 적는다.
  result: { type: 'string', maxLength: 20000 },
  ownerId: nullable({ type: 'string', pattern: UUID }),
  priority: { enum: PRIORITIES },
  start: nullable(date),
  due: nullable(date),
  reviewRequired: { type: 'boolean' },
  docsRequired: { type: 'boolean' },
} as const;

// 수정 요청으로 바꾸자고 할 수 있는 항목. 리뷰 필수 여부와 단계 이동은 요청으로 바꾸지 않는다.
export const requestable = {
  title: { type: 'string', minLength: 1, maxLength: 400 },
  goal: { type: 'string', maxLength: 10000 },
  criteria: { type: 'string', maxLength: 10000 },
  ownerId: nullable({ type: 'string', pattern: UUID }),
  priority: { enum: PRIORITIES },
  start: nullable(date),
  due: nullable(date),
} as const;
export const requestParams = { type: 'object', required: ['request'], properties: { request: { type: 'string', pattern: UUID } } } as const;

export const taskParams = { type: 'object', required: ['task'], properties: { task: { type: 'string', pattern: UUID } } } as const;

export interface Detail {
  projectId: string;
  [key: string]: unknown;
}

/**
 * DB에서 지운 그림의 내용을 저장소에서 지운다. DB의 트랜잭션이 확정된 뒤에만 부른다(되돌려진 삭제 때문에 내용을 잃지 않게).
 * 지우지 못해도 요청은 실패로 돌리지 않는다. DB에서는 이미 지워졌으므로 다시 시도해도 같은 열쇠를 알 수 없다.
 * 대신 남은 열쇠를 경고로 기록해 운영자가 찾아 지울 수 있게 한다. 열쇠는 서버가 만든 임의의 값이라 기록해도 내용이 드러나지 않는다.
 */
export async function discardStored(store: FileStore | null, keys: readonly string[], log: FastifyBaseLogger): Promise<void> {
  await Promise.all(
    keys.map(async (storageKey) => {
      try {
        if (store === null) throw new Error('File store is not configured');
        await store.remove(storageKey);
      } catch (error) {
        log.warn({ err: error, storageKey }, 'stored file was not removed');
      }
    }),
  );
}

export async function detailOf(tx: Transaction, taskId: string): Promise<Detail> {
  const { rows } = await tx.query<{ task: Detail }>('select mandu.task_detail($1) as task', [taskId]);
  return rows[0]!.task;
}

export interface TaskRouteDeps {
  github?: Github;
  config: Config;
  pool: Pool;
  /** 그림의 저장소. 넘기지 않으면 설정의 폴더(MANDU_FILES_DIR)에 만든다. 시험에서 저장소에 무엇이 쓰이는지 볼 때 넘긴다. */
  fileStore?: FileStore;
}

/** 그림의 저장소. 넘겨받은 것이 없으면 설정의 폴더에 만들고, 폴더를 정하지 않았으면 null(그림을 올릴 수 없다). */
export function fileStoreOf(deps: TaskRouteDeps): FileStore | null {
  return deps.fileStore ?? (deps.config.filesDir === undefined ? null : createFileStore(deps.config.filesDir));
}

export async function registerTaskRoutes(app: FastifyInstance, deps: TaskRouteDeps): Promise<void> {
  const { config, pool } = deps;
  const store = fileStoreOf(deps);

  app.get(
    '/api/v1/projects/:project/tasks',
    {
      schema: {
        params: projectParams,
        querystring: { type: 'object', additionalProperties: false, properties: { canceled: { enum: ['1'] } } },
        response: { 200: wrap('tasks', { type: 'array', items: cardSchema }) },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params as { project: string };
      const includeCanceled = (request.query as { canceled?: string }).canceled === '1';
      const tasks = await withScope(pool, { userId: user.id }, async (tx) => {
        return (await tx.query<{ tasks: unknown }>('select mandu.project_tasks($1, $2) as tasks', [project, includeCanceled])).rows[0]!.tasks;
      });
      return { tasks };
    },
  );

  app.post<{ Body: WriteBody<Record<string, unknown>> }>(
    '/api/v1/projects/:project/tasks',
    {
      schema: {
        params: projectParams,
        body: writeBody('create', { required: ['title'], properties: { ...fields, parentId: { type: 'string', pattern: UUID } } }),
        response: { 201: wrap('task', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params as { project: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'create_task', project, params, async () => {
          const created = await tx.query<{ id: string }>('select mandu.create_task($1, $2) as id', [project, JSON.stringify(params)]);
          return { status: 201, body: { task: await detailOf(tx, created.rows[0]!.id) }, project };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.get('/api/v1/tasks/:task', { schema: { params: taskParams, response: { 200: wrap('task', detailSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { task } = request.params as { task: string };
    return { task: await withScope(pool, { userId: user.id }, (tx) => detailOf(tx, task)) };
  });

  // 수정, 상태 이동, 순서 변경. 넘긴 항목만 바꾼다.
  app.patch<{ Body: WriteBody<Record<string, unknown>> }>(
    '/api/v1/tasks/:task',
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
              // status로는 시작(active)과 시작 취소(todo)만 하고, 그 뒤의 이동은 단계를 넘기거나(next) 되돌려서(back) 한다.
              properties: { ...fields, inspection: inspectionInput, solo: soloInput, exceptionReason: opinionSchema, status: { enum: ['todo', 'active'] }, step: { enum: ['next', 'back'] }, reviewerId: nullable({ type: 'string', pattern: UUID }), before: nullable({ type: 'string', pattern: UUID }) },
            },
          },
        },
        response: { 200: wrap('task', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { task } = request.params as { task: string };
      const { update, params } = request.body;
      const verification = await verifyChange(pool, deps.github, (run) => withScope(pool, { userId: user.id }, run), task, request.body);
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'update_task', task, params, async () => {
          await applyChange(tx, task, request.body, verification);
          const detail = await detailOf(tx, task);
          return { status: 200, body: { task: detail }, project: detail.projectId };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.post<{ Body: WriteBody<{ steps: unknown[] }> }>(
    '/api/v1/tasks/:task/flow',
    {
      schema: {
        params: taskParams,
        body: writeBody('change', { required: ['steps'], properties: {
          steps: { type: 'array', minItems: 2, maxItems: 50, items: {
            ...cardProperties.steps.items,
            properties: {
              ...cardProperties.steps.items.properties,
              key: { type: 'string', minLength: 1, maxLength: 40 },
              label: { type: 'string', minLength: 1, maxLength: 40 },
              backTo: nullable({ type: 'integer', minimum: 1, maximum: 49 }),
            },
          } },
        } }),
        response: { 200: wrap('task', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { task } = request.params as { task: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'edit_task_flow', task, params, async () => {
          await tx.query('select mandu.edit_task_flow($1, $2, $3)', [task, update.expectedVersion, JSON.stringify(params.steps)]);
          const detail = await detailOf(tx, task);
          return { status: 200, body: { task: detail }, project: detail.projectId };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 선행 업무를 잇거나 끊는다. 고리가 되는지와 허용 여부는 DB 함수가 판단한다.
  for (const [path, action, fn] of [
    ['predecessors', 'link_task', 'mandu.link_task'],
    ['predecessors/remove', 'unlink_task', 'mandu.unlink_task'],
  ] as const) {
    app.post<{ Body: WriteBody<{ taskId: string }> }>(
      `/api/v1/tasks/:task/${path}`,
      {
        schema: {
          params: taskParams,
          body: writeBody('change', { required: ['taskId'], properties: { taskId: { type: 'string', pattern: UUID } } }),
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { task } = request.params as { task: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, action, task, params, async () => {
            await tx.query(`select ${fn}($1, $2, $3)`, [task, params.taskId, update.expectedVersion]);
            const detail = await detailOf(tx, task);
            return { status: 200, body: { task: detail }, project: detail.projectId };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }

  // 보류와 보류 풀기. 소유자와 팀장만 한다.
  for (const [verb, hold] of [['hold', true], ['unhold', false]] as const) {
    app.post<{ Body: WriteBody<{ reason?: string }> }>(
      `/api/v1/tasks/:task/${verb}`,
      {
        schema: {
          params: taskParams,
          body: writeBody('change', hold ? { required: ['reason'], properties: { reason: { type: 'string', maxLength: 4000 } } } : {}),
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { task } = request.params as { task: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, `${verb}_task`, task, params, async () => {
            await tx.query('select mandu.hold_task($1, $2, $3, $4)', [task, update.expectedVersion, params.reason ?? null, hold]);
            const detail = await detailOf(tx, task);
            return { status: 200, body: { task: detail }, project: detail.projectId };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }

  // 삭제. 소유자와 팀장만 한다. 하위 업무도 함께 지운다. 붙어 있던 그림의 내용도 저장소에서 지운다.
  app.post<{ Body: WriteBody<Record<string, never>> }>(
    '/api/v1/tasks/:task/delete',
    { schema: { params: taskParams, body: writeBody('change'), response: { 200: emptySchema } } },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { task } = request.params as { task: string };
      const { update } = request.body;
      // 지워진 그림의 저장소 열쇠. 응답과 요청 기록(mandu.operations)에는 싣지 않는다.
      let storageKeys: string[] = [];
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'delete_task', task, {}, async () => {
          const { rows } = await tx.query<{ keys: unknown }>('select mandu.delete_task($1, $2) as keys', [task, update.expectedVersion]);
          const keys = rows[0]?.keys;
          storageKeys = Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string') : [];
          return { status: 200, body: {} };
        }),
      );
      // 여기까지 왔으면 삭제가 확정됐다. 거절되거나 되돌려졌으면 위에서 예외로 끝나 저장소를 건드리지 않는다.
      await discardStored(store, storageKeys, request.log);
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 수정 요청. 고칠 수 없는 업무에 바꿀 내용을 올린다. 새로 만드는 요청이라 예상 버전은 0으로 받는다.
  app.post<{ Body: WriteBody<{ changes: Record<string, unknown>; note?: string }> }>(
    '/api/v1/tasks/:task/change-requests',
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
      const user = await requireUser(pool, config, request);
      const { task } = request.params as { task: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'request_task_change', task, params, async () => {
          await tx.query('select mandu.request_task_change($1, $2, $3)', [task, JSON.stringify(params.changes), params.note ?? '']);
          const detail = await detailOf(tx, task);
          return { status: 201, body: { task: detail }, project: detail.projectId };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 수정 요청을 승인하거나 반려하거나(업무를 고칠 수 있는 사람), 거둔다(요청한 사람). 요청은 한 번만 처리한다.
  for (const [verb, sql] of [
    ['approve', 'select mandu.decide_task_change($1, true, $2) as task'],
    ['reject', 'select mandu.decide_task_change($1, false, $2) as task'],
    ['cancel', 'select mandu.cancel_task_change($1) as task'],
  ] as const) {
    app.post<{ Body: WriteBody<{ note?: string }> }>(
      `/api/v1/change-requests/:request/${verb}`,
      {
        schema: {
          params: requestParams,
          body: writeBody('create', verb === 'cancel' ? {} : { properties: { note: { type: 'string', maxLength: 2000 } } }),
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { request: requestId } = request.params as { request: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, `${verb}_task_change`, requestId, params, async () => {
            const { rows } = await tx.query<{ task: string }>(sql, verb === 'cancel' ? [requestId] : [requestId, params.note ?? '']);
            const detail = await detailOf(tx, rows[0]!.task);
            return { status: 200, body: { task: detail }, project: detail.projectId };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }

  await registerFileRoutes(app, deps, store);

  for (const [verb, reopen] of [['cancel', false], ['reopen', true]] as const) {
    app.post<{ Body: WriteBody<{ reason: string }> }>(
      `/api/v1/tasks/:task/${verb}`,
      {
        schema: {
          params: taskParams,
          body: writeBody('change', { required: ['reason'], properties: { reason: { type: 'string', maxLength: 4000 } } }),
          response: { 200: wrap('task', detailSchema) },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { task } = request.params as { task: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, `${verb}_task`, task, params, async () => {
            await tx.query('select mandu.close_or_reopen_task($1, $2, $3, $4)', [task, update.expectedVersion, params.reason, reopen]);
            const detail = await detailOf(tx, task);
            return { status: 200, body: { task: detail }, project: detail.projectId };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }
}

/** 그림을 올리는 경로의 주소와 질의 값. 이름은 보여 주는 데만 쓴다. */
export const uploadSchema = {
  params: taskParams,
  querystring: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 400 } } },
} as const;

/**
 * 그 범위의 경로가 그림만 받게 한다. JSON이나 글자로 보낸 본문은 읽지 않고 거절한다.
 * 그림은 JSON이 아니라 내용 그대로 받는다. 본문 처리기를 올리기 경로만 든 범위에 등록한다.
 * 앱 전체에 등록하면 다른 경로도 그림 형식으로 보낸 본문을 JSON 상한(256 KiB)이 아니라 5MB까지 읽는다.
 */
export function acceptImagesOnly(scope: FastifyInstance): void {
  scope.removeContentTypeParser(['application/json', 'text/plain']);
  scope.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (_request, body, done) => done(null, body));
}

/**
 * 올린 그림을 업무에 붙이고 바뀐 업무 상세를 돌려준다. 브라우저의 올리기 경로와 워커 주소의 올리기 경로가 함께 쓴다.
 * 순서: 붙일 수 있는 사람인지 DB에 묻고, 실제 내용으로 그림인지 확인하고, 저장소에 쓴 뒤 DB에 기록한다. 기록하지 못하면 쓴 내용을 지운다.
 */
export async function attachTaskFile(
  pool: Pool,
  store: FileStore | null,
  request: FastifyRequest<{ Body: unknown; Querystring: { name: string } }>,
  who: { userId: string; channel?: 'worker'; deviceId?: string },
): Promise<Detail> {
  if (store === null) throw new HttpError(404, 'invalid_request', 'Unknown path');
  const { task } = request.params as { task: string };
  const scope = { userId: who.userId, ...(who.channel === undefined ? {} : { channel: who.channel }), ...(who.deviceId === undefined ? {} : { deviceId: who.deviceId }) };
  // 저장소에 쓰기 전에, 이 사람이 이 업무에 붙일 수 있는지 DB에 먼저 묻는다. 거절되면 디스크에 아무것도 쓰지 않는다.
  // 여기서 통과해도 붙이는 순간에 mandu.add_task_file이 다시 판단한다(그 사이에 권한이나 업무가 바뀔 수 있다).
  await withScope(pool, scope, (tx) => tx.query('select mandu.check_task_attach($1)', [task]));
  const bytes = request.body;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw invalidRequest('file.invalid');
  // 요청이 말한 형식을 믿지 않는다. 내용의 앞머리가 받아들이는 그림 형식이고 말한 형식과 같아야 한다.
  const type = sniffImage(bytes);
  const declared = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type === null || type !== declared) throw invalidRequest('file.type_not_allowed');
  const name = cleanName(request.query.name);
  if (name === '') throw invalidRequest('file.name_invalid');

  const stored = await store.put(bytes);
  try {
    return await withScope(pool, { ...scope, access: 'write' }, async (tx) => {
      await tx.query('select mandu.add_task_file($1, $2, $3, $4, $5, $6)', [task, name, type, bytes.length, stored.sha256, stored.key]);
      return detailOf(tx, task);
    });
  } catch (error) {
    // 등록하지 못했으면 저장소에 넣은 내용을 남기지 않는다.
    await discardStored(store, [stored.key], request.log);
    throw error;
  }
}

const fileParams = { type: 'object', required: ['file'], properties: { file: { type: 'string', pattern: UUID } } } as const;

/**
 * 업무에 붙이는 화면 그림.
 * 올릴 때: 크기를 제한하고, 붙일 수 있는 사람인지 DB 함수로 확인하고, 요청이 말한 형식이 아니라 실제 내용으로 그림인지 확인한 뒤 비공개 저장소에 넣는다.
 * 내려 줄 때: 요청마다 그 프로젝트의 구성원인지 다시 확인하고, 확인해 둔 형식으로만 내려 준다.
 */
async function registerFileRoutes(app: FastifyInstance, deps: TaskRouteDeps, store: FileStore | null): Promise<void> {
  const { config, pool } = deps;
  const unavailable = () => new HttpError(404, 'invalid_request', 'Unknown path');

  // 그림은 JSON이 아니라 내용 그대로 받는다. 본문 처리기를 올리기 경로만 든 범위에 등록한다.
  // 앱 전체에 등록하면 다른 경로도 그림 형식으로 보낸 본문을 JSON 상한(256 KiB)이 아니라 5MB까지 읽는다.
  await app.register(async (scope) => {
    acceptImagesOnly(scope);
    scope.post<{ Body: unknown; Querystring: { name: string } }>(
      '/api/v1/tasks/:task/files',
      { bodyLimit: MAX_FILE_BYTES, schema: { ...uploadSchema, response: { 201: wrap('task', detailSchema) } } },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const detail = await attachTaskFile(pool, store, request, { userId: user.id });
        // 등록이 확정된 뒤에 답한다. 답을 보내다 난 오류로는 내용을 지우지 않는다(DB의 기록이 없는 내용을 가리키게 된다).
        return reply.code(201).send({ task: detail });
      },
    );
  });
  app.get('/api/v1/files/:file', { schema: { params: fileParams } }, async (request, reply) => {
    const user = await requireUser(pool, config, request);
    if (store === null) throw unavailable();
    const { file } = request.params as { file: string };
    // 내려 줄 때마다 권한을 다시 확인한다. 구성원이 아니면 없는 파일과 같은 오류가 난다.
    const info = await withScope(pool, { userId: user.id }, async (tx) => {
      const { rows } = await tx.query<{ file: { name: string; contentType: string; size: number; storageKey: string } }>('select mandu.task_file($1) as file', [file]);
      return rows[0]!.file;
    });
    const content = await store.open(info.storageKey);
    if (content === null) throw unavailable();
    return reply
      .header('content-type', info.contentType)
      .header('content-length', content.size)
      // 이름은 보여 주는 데만 쓴다. 따옴표와 줄바꿈이 헤더를 깨지 않게 부호로 바꿔 싣는다.
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(info.name)}`)
      .header('cache-control', 'private, no-store')
      // 그림 안에 무엇이 들어 있든 이 응답에서는 아무것도 실행하거나 불러오지 못하게 한다.
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(content.stream);
  });

  app.post<{ Body: WriteBody<Record<string, never>> }>(
    '/api/v1/files/:file/remove',
    { schema: { params: fileParams, body: writeBody('create'), response: { 200: wrap('task', detailSchema) } } },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      if (store === null) throw unavailable();
      const { file } = request.params as { file: string };
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, request.body.update, 'remove_task_file', file, {}, async () => {
          const { rows } = await tx.query<{ removed: { task: string; storageKey: string } }>('select mandu.remove_task_file($1) as removed', [file]);
          const { task, storageKey } = rows[0]!.removed;
          const detail = await detailOf(tx, task);
          return { status: 200, body: { task: detail, storageKey }, project: detail.projectId };
        }),
      );
      // 저장소의 내용은 DB에서 뗀 것이 확정된 뒤에 지운다. 응답에는 열쇠를 싣지 않는다.
      const body = outcome.body as { task: unknown; storageKey?: string };
      if (body.storageKey !== undefined) await discardStored(store, [body.storageKey], request.log);
      return reply.code(outcome.status).send({ task: body.task });
    },
  );
}
