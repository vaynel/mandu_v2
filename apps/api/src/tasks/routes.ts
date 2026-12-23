import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { projectParams, wrap } from '../projects/routes.js';

/* 업무. 허용 여부, 버전 대조와 상태 이동 규칙은 DB 함수가 판단하고, 여기서는 형식을 확인해 넘긴다. */

const STATUSES = ['todo', 'active', 'review', 'done', 'canceled'];
const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const person = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName'],
  properties: { id: { type: 'string' }, displayName: { type: 'string' } },
} as const;
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const date = { type: 'string', format: 'date' } as const;

const cardProperties = {
  id: { type: 'string' },
  title: { type: 'string' },
  status: { enum: STATUSES },
  priority: { enum: PRIORITIES },
  owner: nullable(person),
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
  stepPosition: nullable({ type: 'integer' }),
  canEdit: { type: 'boolean' },
  canAdvance: { type: 'boolean' },
  waitingOn: { type: 'integer' },
  subtasks: {
    type: 'object',
    additionalProperties: false,
    required: ['total', 'open'],
    properties: { total: { type: 'integer' }, open: { type: 'integer' } },
  },
} as const;

const cardSchema = { type: 'object', additionalProperties: false, required: Object.keys(cardProperties), properties: cardProperties } as const;

// 선행·후속으로 이어진 업무. 제목과 상태만 싣는다.
const linkedSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'title', 'status'],
  properties: { id: { type: 'string' }, title: { type: 'string' }, status: { enum: STATUSES } },
} as const;

const detailProperties = {
  ...cardProperties,
  projectId: { type: 'string' },
  goal: { type: 'string' },
  criteria: { type: 'string' },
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
  canEdit: { type: 'boolean' },
  canManage: { type: 'boolean' },
} as const;

const detailSchema = { type: 'object', additionalProperties: false, required: Object.keys(detailProperties), properties: detailProperties } as const;

// 등록과 수정에서 함께 받는 항목.
const fields = {
  title: { type: 'string', maxLength: 400 },
  goal: { type: 'string', maxLength: 10000 },
  criteria: { type: 'string', maxLength: 10000 },
  ownerId: nullable({ type: 'string', pattern: UUID }),
  priority: { enum: PRIORITIES },
  start: nullable(date),
  due: nullable(date),
  reviewRequired: { type: 'boolean' },
  docsRequired: { type: 'boolean' },
} as const;

const taskParams = { type: 'object', required: ['task'], properties: { task: { type: 'string', pattern: UUID } } } as const;

interface Detail {
  projectId: string;
  [key: string]: unknown;
}

async function detailOf(tx: Transaction, taskId: string): Promise<Detail> {
  const { rows } = await tx.query<{ task: Detail }>('select mandu.task_detail($1) as task', [taskId]);
  return rows[0]!.task;
}

export function registerTaskRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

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
              properties: { ...fields, status: { enum: ['todo', 'active'] }, step: { enum: ['next', 'back'] }, before: nullable({ type: 'string', pattern: UUID }) },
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
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'update_task', task, params, async () => {
          await tx.query('select mandu.update_task($1, $2, $3)', [task, update.expectedVersion, JSON.stringify(params)]);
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
