import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';

const empty = { type: 'object', additionalProperties: false, properties: {} } as const;
const id = { type: 'string', pattern: UUID } as const;
const count = { type: 'integer' } as const;
const fields = {
  id, projectId: id, taskId: id, decisionId: { anyOf: [id, { type: 'null' }] },
  kind: { enum: ['review', 'approval', 'returned', 'agentReview', 'reviewerLeft', 'reinspect', 'request', 'decision'] },
  changeFields: { type: 'array', items: { type: 'string' } },
  project: { type: 'string' }, title: { type: 'string' }, at: { type: 'string' },
};
const items = { type: 'array', maxItems: 50, items: { ...empty, required: Object.keys(fields), properties: fields } };
const list = { ...empty, required: ['count', 'items'], properties: { count, items } };

export function registerNotificationRoutes(app: FastifyInstance, { pool, config }: { pool: Pool; config: Config }): void {
  app.get<{ Querystring: { offset?: string } }>('/api/v1/notifications', {
    schema: {
      querystring: { ...empty, properties: { offset: { type: 'string', pattern: '^[0-9]{1,9}$' } } },
      response: { 200: list },
    },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    return withScope(pool, { userId: user.id }, async (tx) =>
      (await tx.query<{ result: unknown }>('select mandu.my_notifications($1) as result', [request.query.offset ?? 0])).rows[0]!.result,
    );
  });

  app.get('/api/v1/notifications/count', {
    schema: { querystring: empty, response: { 200: { ...empty, required: ['count'], properties: { count } } } },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    return withScope(pool, { userId: user.id }, async (tx) =>
      (await tx.query<{ result: unknown }>('select mandu.my_notifications(null) as result')).rows[0]!.result,
    );
  });

  // 읽은 기록을 새로 만든다. 재전송 결과에는 업무 제목이나 이동할 주소를 남기지 않는다.
  app.post<{ Params: { notification: string }; Body: WriteBody<Record<string, never>> }>('/api/v1/notifications/:notification/read', {
    schema: {
      params: { ...empty, required: ['notification'], properties: { notification: id } },
      querystring: empty, body: writeBody('create'),
      response: { 200: { ...empty, required: ['read'], properties: { read: { type: 'boolean' } } } },
    },
  }, async (request, reply) => {
    const user = await requireUser(pool, config, request);
    const { notification } = request.params;
    const { update, params } = request.body;
    const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
      runOperation(tx, update, 'read_notification', notification, params, async () => {
        const result = await tx.query<{ project: string }>('select mandu.read_notification($1) as project', [notification]);
        return { status: 200, body: { read: true }, project: result.rows[0]!.project };
      }),
    );
    return reply.code(outcome.status).send(outcome.body);
  });
}
