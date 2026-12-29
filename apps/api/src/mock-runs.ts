import { withScope, type Pool } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { setTimeout as sleep } from 'node:timers/promises';
import { requireUser } from './auth/session.js';
import type { Config } from './config.js';
import { HttpError, rateLimited } from './errors.js';
import { runOperation, UUID, writeBody, type WriteBody } from './operations.js';
import { projectParams } from './projects/routes.js';
import { taskParams } from './tasks/routes.js';
import { agentOf, authenticateAgent, tokenHashOf } from './worker/auth.js';
import type { WorkerAccess } from './worker/documents.js';

const strict = (properties: Record<string, object>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const uuid = { type: 'string', pattern: UUID };
const text = { type: 'string' };
const bool = { type: 'boolean' };
const positive = (maximum: number) => ({ type: 'integer', minimum: 1, maximum });
const settings = { enabled: bool, parallelism: positive(1000), minutes: positive(10080), daily: positive(100000) };
const states = { enum: ['off', 'queued', 'claimed', 'running', 'stopping', 'check', 'stopped', 'completed', 'failed'] };
const status = strict({
  runId: nullable(uuid),
  state: states,
  reason: nullable(text),
  device: nullable(text),
  canAllow: bool,
  canStop: bool,
  canConfirm: bool,
  history: { type: 'array', maxItems: 20, items: strict({ state: states, reason: text, actor: nullable(text), at: text, device: nullable(text) }) },
});
const noQuery = strict({});
const saved = { 200: strict({ saved: bool }) };
type Limits = { enabled: boolean; parallelism: number; minutes: number; daily: number };
type Control = { action: string; runId: string | null; state: string };

export function registerMockRoutes(app: FastifyInstance, { pool, config }: { pool: Pool; config: Config }) {
  const projectPath = '/api/v1/projects/:project/mock';
  const taskPath = '/api/v1/tasks/:task/mock';
  app.get<{ Params: { project: string } }>(
    projectPath,
    {
      schema: {
        params: projectParams,
        querystring: noQuery,
        response: {
          200: strict({
            version: { type: 'integer' },
            enabled: bool,
            parallelism: nullable(settings.parallelism),
            minutes: nullable(settings.minutes),
            daily: nullable(settings.daily),
          }),
        },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      return withScope(
        pool,
        { userId: user.id },
        async (tx) => (await tx.query('select mandu.mock_settings($1) as value', [request.params.project])).rows[0]!.value,
      );
    },
  );
  app.post<{ Params: { project: string }; Body: WriteBody<Limits> }>(
    projectPath,
    {
      schema: { params: projectParams, querystring: noQuery, body: writeBody('change', strict(settings)), response: saved },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params;
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'configure_mock', project, params, async () => {
          await tx.query('select mandu.configure_mock($1,$2,$3,$4,$5,$6)', [
            project,
            update.expectedVersion,
            params.enabled,
            params.parallelism,
            params.minutes,
            params.daily,
          ]);
          return { project, status: 200, body: { saved: true } };
        }),
      );
      return outcome.body;
    },
  );
  app.get<{ Params: { task: string } }>(
    taskPath,
    {
      schema: { params: taskParams, querystring: noQuery, response: { 200: strict({ run: nullable(status) }) } },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      return withScope(pool, { userId: user.id }, async (tx) => (await tx.query('select mandu.mock_status($1) as run', [request.params.task])).rows[0]!);
    },
  );
  app.post<{ Params: { task: string }; Body: WriteBody<Control> }>(
    taskPath,
    {
      schema: {
        params: taskParams,
        querystring: noQuery,
        body: writeBody(
          'change',
          strict({
            action: { enum: ['allow', 'stop', 'confirm'] },
            runId: nullable(uuid),
            state: states,
          }),
        ),
        response: saved,
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { task } = request.params;
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'control_mock', task, params, async () => {
          const result = await tx.query('select mandu.control_mock($1,$2,$3,$4,$5) as project', [
            task,
            update.expectedVersion,
            params.action,
            params.runId,
            params.state,
          ]);
          return { project: result.rows[0]!.project, status: 200, body: { saved: true } };
        }),
      );
      return outcome.body;
    },
  );
}

type Lease = { taskId: string; runId: string; instance: string; action: string };

export function registerMockWorker(worker: FastifyInstance, pool: Pool, { read, write }: WorkerAccess) {
  // 한 API 인스턴스에서만 대기를 관리한다. 대기 중에는 트랜잭션과 연결을 잡지 않는다.
  const waiting = new Map<string, symbol>();
  worker.get<{ Querystring: { runId?: string; wait?: string } }>(
    '/worker/v1/mock/changes',
    {
      schema: {
        querystring: { type: 'object', additionalProperties: false, properties: { runId: uuid, wait: { enum: ['0', '1'] } } },
        response: {
          200: {
            anyOf: [strict({ kind: { const: 'stop' } }), strict({ kind: { const: 'mock' }, taskId: uuid, runId: uuid, generation: positive(2147483647) })],
          },
        },
      },
    },
    async (request, reply) => {
      const device = agentOf(request).deviceId;
      // 같은 서버의 다른 데몬이 배정을 기다려도 이미 시작한 실행의 중지 신호는 받아야 한다.
      const slot = device + (request.query.runId ? '/stop' : '/offer');
      if (waiting.has(slot) || waiting.size >= 128) throw rateLimited(1);
      const ticket = Symbol();
      waiting.set(slot, ticket);
      const release = () => {
        if (waiting.get(slot) === ticket) waiting.delete(slot);
      };
      reply.raw.once('close', release);
      const until = performance.now() + (request.query.wait === '1' ? 20_000 : 0);
      try {
        for (;;) {
          const change = await read(
            request,
            async (tx) => (await tx.query('select mandu.mock_changes($1) as value', [request.query.runId ?? null])).rows[0]!.value,
          );
          if (change !== null) return change;
          if (performance.now() >= until || reply.raw.destroyed) return reply.code(204).send();
          await sleep(1000);
          if (reply.raw.destroyed) return;
          await authenticateAgent(pool, request);
        }
      } finally {
        release();
      }
    },
  );

  worker.post<{ Body: WriteBody<Lease> }>(
    '/worker/v1/mock/leases',
    {
      schema: {
        querystring: noQuery,
        body: writeBody(
          'change',
          strict({
            taskId: uuid,
            runId: uuid,
            instance: uuid,
            action: { enum: ['claim', 'start', 'renew', 'completed', 'failed', 'terminated', 'unknown'] },
          }),
        ),
        response: { 200: strict({ ttlMs: { type: 'integer' } }) },
      },
    },
    async (request) => {
      const { params, update } = request.body;
      const { taskId, runId, instance, action } = params;
      // 재전송한 응답으로는 시작하거나 기한을 늘릴 수 없다. 종료 접수만 같은 응답을 준다.
      let fresh = false;
      const outcome = await write(request, 'mock_lease', agentOf(request).devicePublicId, request.body, async (tx) => {
        const result = await tx.query('select mandu.mock_lease($1,$2,$3,$4,$5,$6) as lease', [
          taskId,
          runId,
          update.expectedVersion,
          instance,
          action,
          tokenHashOf(request),
        ]);
        const { project, ttlMs } = result.rows[0]!.lease;
        fresh = true;
        return { status: 200, project, body: { ttlMs } };
      });
      if (!fresh && ['claim', 'start', 'renew'].includes(action)) throw new HttpError(409, 'lease_lost', 'Lease already consumed');
      return outcome.body;
    },
  );
}
