import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import type { WorkerAccess } from '../worker/documents.js';
import { emptySchema, personSchema, projectParams, ROLES, wrap } from './routes.js';

const strict = (properties: Record<string, object>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const uuid = { type: 'string', pattern: UUID };
const integer = { type: 'integer' };
const bool = { type: 'boolean' };
const field = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength, pattern: '^[^\\u0000\\uD800-\\uDFFF]*$' });
const fields = strict({ name: field(60), role: field(200), approach: field(500), decide: field(300), ask: field(300) });
const revision = { by: personSchema, at: { type: 'string' }, version: integer };
export const myPersonaSchema = nullable(strict({ ...revision, fields, byManager: bool }));
const editors = { type: 'array', items: personSchema };
const settings = strict({
  version: integer,
  canEdit: bool,
  canConfigure: bool,
  restricted: bool,
  editors,
  members: { type: 'array', items: strict({ ...personSchema.properties, role: { enum: ROLES } }) },
  history: { type: 'array', items: strict({ ...revision, fields: nullable(fields), restricted: nullable(bool), editors: nullable(editors) }) },
});
const saved = { 200: wrap('version', integer) };
const change = writeBody('change');
const saveSchema = {
  params: projectParams,
  querystring: emptySchema,
  body: {
    ...change,
    properties: {
      ...change.properties,
      params: { oneOf: [strict({ agent: uuid, ...fields.properties }), strict({ agent: uuid, clear: { const: true } })] },
    },
  },
  response: saved,
};
type Project = { project: string };
type Persona = { agent: string; name: string; role: string; approach: string; decide: string; ask: string } | { agent: string; clear: true };
type Save = { Params: Project; Body: WriteBody<Persona> };
type Policy = { restricted: boolean; editors: string[] };

async function save(tx: Transaction, project: string, { update, params }: WriteBody<Persona>) {
  const clear = 'clear' in params;
  const result = await tx.query<{ version: string }>('select mandu.set_persona($1,$2,$3,$4,$5,$6,$7,$8,$9) as version', [
    project,
    params.agent,
    update.expectedVersion,
    ...(clear ? [null, null, null, null, null] : [params.name, params.role, params.approach, params.decide, params.ask]),
    clear,
  ]);
  return { project, status: 200, body: { version: Number(result.rows[0]!.version) } };
}

export function registerPersonaWorker(worker: FastifyInstance, { write }: WorkerAccess) {
  worker.post<Save>('/worker/v1/projects/:project/personas', { schema: saveSchema }, async (request) => {
    const { project } = request.params;
    return (await write(request, 'set_persona', project, request.body, (tx) => save(tx, project, request.body))).body;
  });
}

export function registerPersonas(app: FastifyInstance, { pool, config }: { pool: Pool; config: Config }) {
  const path = '/api/v1/projects/:project/personas';
  app.get<{ Params: Project; Querystring: { agent?: string; before?: string } }>(
    path,
    {
      schema: {
        params: projectParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { agent: uuid, before: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' } },
        },
        response: { 200: settings },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      return withScope(pool, { userId: user.id }, async (tx) => {
        // 권한을 통째로 저장하므로 목록도 권한과 같은 시점의 구성원이어야 한다.
        const { rows } = await tx.query(
          `select mandu.persona_settings($1,$2,$3) ||
        jsonb_build_object('members', case when $2::uuid is null then mandu.project_members($1) else '[]'::jsonb end) as settings`,
          [request.params.project, request.query.agent ?? null, request.query.before ?? null],
        );
        return rows[0]!.settings;
      });
    },
  );

  app.post<Save>(path, { schema: saveSchema }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params;
    const { update, params } = request.body;
    const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
      runOperation(tx, update, 'set_persona', project, params, () => save(tx, project, request.body)),
    );
    return outcome.body;
  });

  app.post<{ Params: Project; Body: WriteBody<Policy> }>(
    path + '/permissions',
    {
      schema: {
        params: projectParams,
        querystring: emptySchema,
        body: writeBody('change', strict({ restricted: bool, editors: { type: 'array', items: uuid, uniqueItems: true, maxItems: 5000 } })),
        response: saved,
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params;
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'configure_personas', project, params, async () => {
          const { rows } = await tx.query<{ version: string }>('select mandu.configure_personas($1,$2,$3,$4) as version', [
            project,
            update.expectedVersion,
            params.restricted,
            params.editors,
          ]);
          return { project, status: 200, body: { version: Number(rows[0]!.version) } };
        }),
      );
      return outcome.body;
    },
  );
}
