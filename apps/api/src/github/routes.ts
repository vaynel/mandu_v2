import { inspectionsOf, inspectionsSchema } from './inspections.js';
import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { forbidden, invalidRequest, versionConflict } from '../errors.js';
import { runOperation, type WriteBody, writeBody } from '../operations.js';
import { registerCreation } from './creation.js';
import { personSchema, projectParams } from '../projects/routes.js';
import { taskParams } from '../tasks/routes.js';
import type { WorkerAccess } from '../worker/documents.js';
import { type Github, linksOf } from './service.js';

const text = { type: 'string' };
const bool = { type: 'boolean' };
const number = { type: 'integer', minimum: 1, maximum: 2147483647 };
const strict = (properties: Record<string, object>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const noQuery = strict({});
const version = strict({ version: { type: 'integer' } });
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const pullFields = strict({
  creation: strict({ projectVersion: { type: 'integer' }, repository: text, allowed: bool, base: text, requests: { type: 'array', maxItems: 10, items: strict({
    head: text, base: text, at: text, by: personSchema, number: nullable(number), canDismiss: bool,
  }) } }),
  editable: bool,
  items: { type: 'array', maxItems: 10, items: strict({
    number, url: nullable(text), checkedAt: text,
    current: nullable(strict({ title: text, head: text, state: { enum: ['open', 'draft', 'closed', 'merged'] },
      checks: { enum: ['none', 'pending', 'failure', 'success'] } })),
  }) },
});
export const pullsSchema = nullable({ ...pullFields, required: ['editable','items'] });

async function settings(tx: Transaction, project: string) {
  return (await tx.query<{ info: { connected: boolean; enabled: boolean; fingerprint: string | null; version: number } }>('select mandu.github_settings($1) as info', [project])).rows[0]!.info;
}

export function registerGithubRoutes(app: FastifyInstance, { pool, config, github }: { pool: Pool; config: Config; github?: Github }) {
  const path = '/api/v1/projects/:project/github';
  app.get<{ Params: { project: string } }>(path, {
    schema: { params: projectParams, querystring: noQuery, response: { 200: {
      ...strict({ available: bool, connected: bool, name: nullable(text), createPulls: bool }),
      required: ['available','connected','name'],
    } } },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params;
    const info = await withScope(pool, { userId: user.id }, (tx) => settings(tx, project));
    const repo = github?.approved(project, user.publicId);
    const approved = repo && repo.approval.ownerId === user.id && (!info.connected || info.fingerprint === repo.proof);
    const name = approved && (info.connected ? repo.verified : repo.canPreview) ? repo.approval.name : null;
    return { available: name !== null, connected: info.connected, name,
      ...(approved && info.connected && repo.canCreate && { createPulls: info.enabled }) };
  });

  app.post<{ Params: { project: string }; Body: WriteBody<{ enabled: boolean }> }>(path + '/creation', {
    schema: { params: projectParams, querystring: noQuery, body: writeBody('change', {
      required: ['enabled'], properties: { enabled: bool },
    }), response: { 200: version } },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params;
    const { update, params } = request.body;
    const repo = github?.approved(project, user.publicId);
    if (!repo || repo.approval.ownerId !== user.id || (params.enabled && !repo.canCreate)) throw forbidden();
    const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
      runOperation(tx, update, 'github.creation', project, params, async () => {
        const result = await tx.query<{ version: string }>('select mandu.allow_pull_creation($1,$2,$3,$4) as version',
          [project, update.expectedVersion, repo.proof, params.enabled]);
        return { status: 200, project, body: { version: Number(result.rows[0]!.version) } };
      }));
    return outcome.body;
  });

  app.post<{ Params: { project: string }; Body: WriteBody<{ connect: boolean }> }>(path, {
    schema: { params: projectParams, querystring: noQuery, body: writeBody('change', { required: ['connect'], properties: { connect: bool } }), response: { 200: version } },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params;
    const { params, update } = request.body;
    const repo = github?.approved(project, user.publicId);
    const info = await withScope(pool, { userId: user.id }, (tx) => settings(tx, project));
    if (params.connect && !info.connected) {
      if (!repo || repo.approval.ownerId !== user.id) throw forbidden();
      await repo.authorize().catch(() => { throw forbidden(); });
    }
    const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
      runOperation(tx, update, 'github.repository', project, params, async () => {
        if (params.connect && (!repo || info.connected)) throw forbidden();
        const result = await tx.query<{ version: string }>('select mandu.set_github($1,$2,$3,$4) as version',
          [project, update.expectedVersion, user.publicId, params.connect ? repo!.proof : null]);
        return { status: 200, project, body: { version: Number(result.rows[0]!.version) } };
      }));
    return outcome.body;
  });

  app.get<{ Params: { task: string } }>('/api/v1/tasks/:task/pulls', {
    schema: { params: taskParams, querystring: noQuery, response: { 200: strict({ pulls: pullsSchema }) } },
  }, async (request) => {
    const user = await requireUser(pool, config, request);
    return { pulls: github ? await withScope(pool, { userId: user.id }, (tx) => github.view(tx, request.params.task)) : null };
  });

  registerPullWrite(app, '/api/v1', { github, pool, config }, {
    async read(request, run) {
      const user = await requireUser(pool, config, request);
      return withScope(pool, { userId: user.id }, run);
    },
    async write(request, action, target, body, run) {
      const user = await requireUser(pool, config, request);
      return withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, body.update, action, target, body.params, () => run(tx)));
    },
  });
}

export function registerPullWrite(app: FastifyInstance, prefix: '/worker/v1' | '/api/v1', deps: { github?: Github | undefined; pool: Pool; config: Config }, access: WorkerAccess) {
  const { github } = deps;
  registerCreation(app, prefix, deps, access);
  app.get<{ Params: { task: string }; Querystring: { offset?: string } }>(prefix + '/tasks/:task/inspections', {
    schema: { params: taskParams, querystring: { type: 'object', additionalProperties: false,
      properties: { offset: { type: 'string', pattern: '^[0-9]{1,7}$' } } }, response: { 200: inspectionsSchema } },
  }, (request) => access.read(request, (tx) => inspectionsOf(tx, request.params.task, github, Number(request.query.offset ?? 0))));

  app.post<{ Params: { task: string }; Body: WriteBody<{ number: number; link: boolean }> }>(prefix + '/tasks/:task/pulls', {
    schema: { params: taskParams, querystring: noQuery, body: writeBody('change', { required: ['number', 'link'], properties: { number, link: bool } }), response: { 200: version } },
  }, async (request) => {
    const { task } = request.params;
    const { params, update } = request.body;
    const info = await access.read(request, (tx) => linksOf(tx, task));
    if (!info?.editable || !github) throw forbidden();
    const repo = github.connected(info);
    if (!repo) throw forbidden();
    const existing = info.items.find((item) => item.number === params.number);
    if (params.link && !existing && info.items.length >= 10 && info.version === update.expectedVersion) throw invalidRequest('github.limit');
    const valid = () => access.read(request, async (tx) => {
      const current = await linksOf(tx, task);
      return current?.generation === info.generation && github.connected(current) === repo
        && current.editable === true && current.version === info.version;
    });
    // 외부 요청 중에는 업무나 DB 연결을 잡지 않는다. 저장할 때 권한, 연결과 버전을 다시 대조한다.
    const reading = params.link && !existing && info.version === update.expectedVersion
      ? await repo.authorize(valid).then((auth) => repo.read(auth, params.number, undefined, valid)).catch(() => { throw invalidRequest('github.unverified'); })
      : null;
    let linked: string | undefined;
    const outcome = await access.write(request, 'github.pull', task, request.body, async (tx) => {
      if (info.version !== update.expectedVersion) throw versionConflict();
      const { rows } = await tx.query<{ result: { version: number; link?: string } }>(
        'select mandu.set_github_pull($1,$2,$3,$4,$5,$6,$7) as result',
        [task, update.expectedVersion, info.generation, repo.proof, info.owner, params.number, params.link ? reading?.pr.value.head ?? existing?.head : null]);
      const result = rows[0]!.result;
      linked = result.link;
      return { status: 200, project: info.project, body: { version: result.version } };
    });
    if (linked && reading) github.remember(linked, reading);
    return outcome.body;
  });
}
