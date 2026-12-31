import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireUser, sessionCookies, tokenHash } from '../auth/session.js';
import type { Config } from '../config.js';
import type { Github } from '../github/service.js';
import { runOperation, type WriteBody, writeBody } from '../operations.js';
import { emptySchema, projectParams, wrap } from './routes.js';

const strict = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const text = { type: 'string' };
const integer = { type: 'integer' };
const nullableText = { anyOf: [text, { type: 'null' }] };
const state = { enum: ['active', 'archived'] };
const impactSchema = strict({
  name: text,
  version: integer,
  state,
  reauthUntil: nullableText,
  members: integer,
  documents: integer,
  tasks: integer,
  active: integer,
  review: integer,
  unconfirmedRuns: integer,
  ongoing: { type: 'array', items: strict({ id: text, title: text, status: { enum: ['active', 'review'] } }) },
  repository: strict({ connected: { type: 'boolean' }, name: nullableText }),
});
const pendingSchema = strict({ id: text, name: text, version: integer, priorState: state, requestedAt: text, undoUntil: text });
const path = '/api/v1/projects/:project/deletion';
type Params = { project: string };

export function registerDeletionRoutes(app: FastifyInstance, { config, pool, github }: { config: Config; pool: Pool; github?: Github }) {
  const session = (request: FastifyRequest) => tokenHash(config.sessionSecret, request.cookies[sessionCookies(config).session]);

  app.get<{ Params: Params; Querystring: { offset?: string } }>(
    path,
    {
      schema: {
        params: projectParams,
        querystring: { type: 'object', additionalProperties: false, properties: { offset: { type: 'string', pattern: '^[0-9]{1,9}$' } } },
        response: { 200: wrap('impact', impactSchema) },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params;
      const { fingerprint, ...impact } = await withScope(pool, { userId: user.id }, async (tx) => {
        const result = await tx.query<{ impact: { fingerprint: string | null } }>('select mandu.deletion_impact($1,$2,$3) as impact', [
          project,
          session(request),
          Number(request.query.offset ?? 0),
        ]);
        return result.rows[0]!.impact;
      });
      const repo = github?.approved(project, user.publicId);
      const name = repo?.verified && repo.approval.ownerId === user.id && repo.proof === fingerprint ? repo.approval.name : null;
      return { impact: { ...impact, repository: { connected: fingerprint !== null, name } } };
    },
  );

  app.post<{ Params: Params; Body: WriteBody<{ name: string }> }>(
    path,
    {
      schema: {
        params: projectParams,
        querystring: emptySchema,
        body: writeBody('change', { required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 120 } } }),
        response: { 200: emptySchema },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params;
      const { update, params } = request.body;
      let changed = false;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'request_project_deletion', project, params, async () => {
          await tx.query('select mandu.request_project_deletion($1,$2,$3,$4)', [project, update.expectedVersion, params.name, session(request)]);
          changed = true;
          // 요청 직후에는 소유자도 프로젝트를 읽을 수 없다. 재전송용 확인에는 프로젝트 정보를 담지 않는다.
          return { status: 200, body: {} };
        }),
      );
      if (changed) github?.cancelPendingReads(project);
      return outcome.body;
    },
  );

  app.get(
    '/api/v1/me/project-deletions',
    {
      schema: { querystring: emptySchema, response: { 200: wrap('projects', { type: 'array', items: pendingSchema }) } },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      return withScope(pool, { userId: user.id }, async (tx) => (await tx.query('select mandu.my_project_deletions() as projects')).rows[0]!);
    },
  );

  app.post<{ Params: Params; Body: WriteBody<Record<string, never>> }>(
    path + '/undo',
    {
      schema: { params: projectParams, querystring: emptySchema, body: writeBody('change'), response: { 200: strict({ version: integer }) } },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params;
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'undo_project_deletion', project, params, async () => {
          const result = await tx.query('select mandu.undo_project_deletion($1,$2) as version', [project, update.expectedVersion]);
          return { status: 200, project, body: { version: Number(result.rows[0]!.version) } };
        }),
      );
      return outcome.body;
    },
  );
}
