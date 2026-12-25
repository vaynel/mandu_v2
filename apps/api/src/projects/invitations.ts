import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { emptySchema, GRANTABLE_ROLES, kindSchema, personSchema, projectParams, ROLES, wrap } from './routes.js';

/* 초대. 대상 계정을 정해 만들고 그 계정만 수락한다. AI 팀원에게 온 초대는 그 계정을 책임지는 사람이 수락한다. 허용 여부는 DB 함수가 판단한다. */

const invitationParams = { type: 'object', required: ['invitation'], properties: { invitation: { type: 'string', pattern: UUID } } } as const;

const createdSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'role', 'expiresAt'],
  properties: { id: { type: 'string' }, role: { enum: GRANTABLE_ROLES }, expiresAt: { type: 'string' } },
} as const;

// 받은 초대와 보낸 초대에는 소유권 이전 요청(역할 owner)도 함께 나온다.
const receivedSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'projectName', 'role', 'invitedBy', 'invitedByKind', 'for', 'expiresAt'],
  properties: {
    id: { type: 'string' },
    projectName: { type: 'string' },
    role: { enum: ROLES },
    invitedBy: { type: 'string' },
    invitedByKind: kindSchema,
    // 내가 책임지는 AI 팀원에게 온 초대이면 그 AI 계정. 나에게 온 초대이면 null.
    for: { anyOf: [personSchema, { type: 'null' }] },
    expiresAt: { type: 'string' },
  },
} as const;

const sentSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'role', 'account', 'invitedBy', 'invitedByKind', 'expiresAt'],
  properties: {
    id: { type: 'string' },
    role: { enum: ROLES },
    account: personSchema,
    invitedBy: { type: 'string' },
    invitedByKind: kindSchema,
    expiresAt: { type: 'string' },
  },
} as const;

const list = (item: object) => wrap('invitations', { type: 'array', items: item });

export function registerInvitationRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  // 내가 받은 초대. 내가 책임지는 AI 팀원에게 온 초대도 함께 나온다.
  app.get('/api/v1/invitations', { schema: { response: { 200: list(receivedSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const invitations = await withScope(pool, { userId: user.id }, async (tx) => {
      return (await tx.query<{ invitations: unknown }>('select mandu.my_invitations() as invitations')).rows[0]!.invitations;
    });
    return { invitations };
  });

  // 프로젝트에서 보낸 초대. 소유자와 관리자만 본다.
  app.get('/api/v1/projects/:project/invitations', { schema: { params: projectParams, response: { 200: list(sentSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params as { project: string };
    const invitations = await withScope(pool, { userId: user.id }, async (tx) => {
      return (await tx.query<{ invitations: unknown }>('select mandu.project_invitations($1) as invitations', [project])).rows[0]!.invitations;
    });
    return { invitations };
  });

  app.post<{ Body: WriteBody<{ accountId: string; role: string }> }>(
    '/api/v1/projects/:project/invitations',
    {
      schema: {
        params: projectParams,
        body: writeBody('create', {
          required: ['accountId', 'role'],
          properties: { accountId: { type: 'string', pattern: UUID }, role: { type: 'string', maxLength: 32 } },
        }),
        response: { 201: wrap('invitation', createdSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params as { project: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'invite', project, params, async () => {
          const { rows } = await tx.query<{ invitation: unknown }>('select mandu.invite($1, $2, $3) as invitation', [project, params.accountId, params.role]);
          return { status: 201, body: { invitation: rows[0]!.invitation }, project };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 받은 초대에 답하거나 보낸 초대를 취소한다. 초대는 한 번만 쓸 수 있으므로 예상 버전은 0으로 받는다.
  for (const [verb, sql] of [
    ['accept', 'select mandu.accept_invitation($1) as project'],
    ['decline', 'select mandu.decline_invitation($1)'],
    ['cancel', 'select mandu.cancel_invitation($1)'],
  ] as const) {
    app.post<{ Body: WriteBody<Record<string, never>> }>(
      `/api/v1/invitations/:invitation/${verb}`,
      {
        schema: {
          params: invitationParams,
          body: writeBody('create'),
          response: { 200: verb === 'accept' ? wrap('project', { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } }) : emptySchema },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { invitation } = request.params as { invitation: string };
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, request.body.update, `${verb}_invitation`, invitation, {}, async () => {
            const { rows } = await tx.query<{ project?: string }>(sql, [invitation]);
            const project = rows[0]?.project;
            return verb === 'accept' && project !== undefined ? { status: 200, body: { project: { id: project } }, project } : { status: 200, body: {} };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }
}
