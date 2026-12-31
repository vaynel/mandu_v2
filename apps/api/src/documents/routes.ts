import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { type Outcome, runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { personSchema as person, projectParams, wrap } from '../projects/routes.js';

/* 프로젝트 문서(작업 규칙, 결정 기록, 참고 문서)와 공통 규칙, AI의 변경 요청.
   누가 읽고 바꾸고 승인할 수 있는지는 DB 함수(026, 027)가 판단하고, 여기서는 형식을 확인해 넘긴다.
   이 파일의 경로는 사람의 것(/api/v1)이다. AI가 읽고 등록하고 요청하는 경로는 worker/documents.ts에 있고, 워커 주소에는 승인과 반려 경로를 두지 않는다. */

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const text = { type: 'string' } as const;
const strict = <T extends Record<string, object>>(properties: T) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties }) as const;

export const DOCUMENT_KINDS = ['rule', 'decision', 'reference', 'common'];
const projectRef = strict({ id: text, name: text });
const change = { enum: ['create', 'edit', 'retire', 'restore'] };

export const documentSummary = {
  id: text,
  kind: { enum: DOCUMENT_KINDS },
  title: text,
  version: { type: 'integer' },
  retired: { type: 'boolean' },
  // 지금 내용을 쓴 계정과, 이 버전을 직접 쓰거나 승인한 사람. approvedBy가 null이면 AI가 승인 없이 쓴 참고 문서다.
  writtenBy: nullable(person),
  approvedBy: nullable(person),
  changedAt: text,
  openRequests: { type: 'integer' },
} as const;

export const documentRequestSummary = {
  id: text,
  action: { enum: ['create', 'edit', 'retire'] },
  kind: { enum: DOCUMENT_KINDS },
  documentId: nullable(text),
  title: text,
  by: nullable(person),
  at: text,
  // 요청한 뒤 원문이 바뀌어 승인할 수 없는지.
  stale: { type: 'boolean' },
} as const;
export const documentRequestItem = strict(documentRequestSummary);

const group = strict({ total: { type: 'integer' }, items: { type: 'array', maxItems: 200, items: strict(documentSummary) } });
const listSchema = strict({
  rule: group,
  decision: group,
  reference: group,
  retired: group,
  requests: { type: 'array', items: documentRequestItem },
  canManage: { type: 'boolean' },
  // 적용 중인 작업 규칙의 합계와 한도(글자 수).
  used: { type: 'integer' },
  limit: { type: 'integer' },
});
const commonSchema = strict({ items: { type: 'array', items: strict(documentSummary) }, requests: { type: 'array', items: documentRequestItem }, used: { type: 'integer' }, limit: { type: 'integer' } });

const detailSchema = strict({
  ...documentSummary,
  body: text,
  change,
  reason: text,
  project: nullable(projectRef),
  // 결정 요청에 답하며 등록한 결정 기록이면 그 요청.
  source: nullable(strict({ id: text, question: text })),
  versions: {
    type: 'array',
    maxItems: 50,
    items: strict({
      version: { type: 'integer' },
      change,
      restoredFrom: nullable({ type: 'integer' }),
      reason: text,
      writtenBy: nullable(person),
      approvedBy: nullable(person),
      requestedBy: nullable(person),
      device: nullable(text),
      at: text,
    }),
  },
  requests: { type: 'array', items: documentRequestItem },
  canManage: { type: 'boolean' },
});
const versionSchema = strict({ version: { type: 'integer' }, title: text, body: text, at: text });

const content = strict({ title: text, body: text });
const requestSchema = strict({
  ...documentRequestSummary,
  state: { enum: ['open', 'approved', 'rejected', 'withdrawn'] },
  reason: text,
  project: nullable(projectRef),
  // 바꿀 내용. 폐지 요청이면 null.
  proposed: nullable(content),
  // 요청한 AI가 읽은 때의 원문. 새 문서의 요청이면 null.
  base: nullable(content),
  decidedBy: nullable(person),
  note: nullable(text),
  decidedAt: nullable(text),
  canDecide: { type: 'boolean' },
});

export const documentParams = { type: 'object', required: ['document'], properties: { document: { type: 'string', pattern: UUID } } } as const;
export const documentRequestParams = { type: 'object', required: ['request'], properties: { request: { type: 'string', pattern: UUID } } } as const;
const versionParams = {
  type: 'object',
  required: ['document', 'version'],
  properties: { document: { type: 'string', pattern: UUID }, version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' } },
} as const;

/** 제목과 내용의 입력. 정확한 한도와 사유는 DB 함수가 정한다. 여기서는 터무니없이 긴 값만 막는다. */
export const documentFields = { title: { type: 'string', maxLength: 500 }, body: { type: 'string', maxLength: 40_000 } } as const;
export const reasonField = { type: 'string', maxLength: 2000 } as const;

interface Document {
  project: { id: string } | null;
  [key: string]: unknown;
}

export async function documentOf(tx: Transaction, id: string): Promise<Document> {
  return (await tx.query<{ document: Document }>('select mandu.document_detail($1) as document', [id])).rows[0]!.document;
}
export async function requestOf(tx: Transaction, id: string): Promise<Document> {
  return (await tx.query<{ request: Document }>('select mandu.document_request($1) as request', [id])).rows[0]!.request;
}

/** 쓰기의 결과. 공통 규칙은 프로젝트에 속하지 않아 project를 싣지 않는다. */
export const outcomeOf = (status: number, key: string, value: Document): Outcome => ({ status, body: { [key]: value }, ...(value.project === null ? {} : { project: value.project.id }) });

export function registerDocumentRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  app.get('/api/v1/projects/:project/documents', { schema: { params: projectParams, response: { 200: wrap('documents', listSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params as { project: string };
    const documents = await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ documents: unknown }>('select mandu.project_documents($1) as documents', [project])).rows[0]!.documents);
    return { documents };
  });

  // 내 공통 규칙. 누구의 것인지는 로그인한 계정으로만 정해진다.
  app.get('/api/v1/common-rules', { schema: { response: { 200: wrap('rules', commonSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const rules = await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ rules: unknown }>('select mandu.my_common_rules() as rules')).rows[0]!.rules);
    return { rules };
  });

  app.get('/api/v1/documents/:document', { schema: { params: documentParams, response: { 200: wrap('document', detailSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { document } = request.params as { document: string };
    return { document: await withScope(pool, { userId: user.id }, (tx) => documentOf(tx, document)) };
  });

  app.get('/api/v1/documents/:document/versions/:version', { schema: { params: versionParams, response: { 200: wrap('version', versionSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { document, version } = request.params as { document: string; version: string };
    const found = await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ version: unknown }>('select mandu.document_version($1, $2) as version', [document, Number(version)])).rows[0]!.version);
    return { version: found };
  });

  // 등록. 프로젝트 문서는 소유자와 팀장, 공통 규칙은 본인만 한다.
  app.post<{ Body: WriteBody<{ kind: string; title: string; body: string }> }>(
    '/api/v1/projects/:project/documents',
    {
      schema: {
        params: projectParams,
        body: writeBody('create', { required: ['kind', 'title', 'body'], properties: { kind: { enum: ['rule', 'decision', 'reference'] }, ...documentFields } }),
        response: { 201: wrap('document', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { project } = request.params as { project: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'create_document', project, params, async () => {
          const { rows } = await tx.query<{ id: string }>('select mandu.create_document($1, $2, $3, $4) as id', [project, params.kind, params.title, params.body]);
          return outcomeOf(201, 'document', await documentOf(tx, rows[0]!.id));
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.post<{ Body: WriteBody<{ title: string; body: string }> }>(
    '/api/v1/common-rules',
    { schema: { body: writeBody('create', { required: ['title', 'body'], properties: documentFields }), response: { 201: wrap('document', detailSchema) } } },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'create_common_rule', null, params, async () => {
          const { rows } = await tx.query<{ id: string }>("select mandu.create_document(null, 'common', $1, $2) as id", [params.title, params.body]);
          return outcomeOf(201, 'document', await documentOf(tx, rows[0]!.id));
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 수정, 폐지, 이전 내용 복원. 읽은 문서의 버전을 함께 보낸다.
  app.patch<{ Body: WriteBody<{ title: string; body: string; reason?: string }> }>(
    '/api/v1/documents/:document',
    {
      schema: {
        params: documentParams,
        body: writeBody('change', { required: ['title', 'body'], properties: { ...documentFields, reason: reasonField } }),
        response: { 200: wrap('document', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { document } = request.params as { document: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'update_document', document, params, async () => {
          await tx.query('select mandu.update_document($1, $2, $3, $4, $5)', [document, update.expectedVersion, params.title, params.body, params.reason ?? '']);
          return outcomeOf(200, 'document', await documentOf(tx, document));
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.post<{ Body: WriteBody<{ reason?: string }> }>(
    '/api/v1/documents/:document/retire',
    { schema: { params: documentParams, body: writeBody('change', { properties: { reason: reasonField } }), response: { 200: wrap('document', detailSchema) } } },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { document } = request.params as { document: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'retire_document', document, params, async () => {
          await tx.query('select mandu.retire_document($1, $2, $3)', [document, update.expectedVersion, params.reason ?? '']);
          return outcomeOf(200, 'document', await documentOf(tx, document));
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.post<{ Body: WriteBody<{ version: number }> }>(
    '/api/v1/documents/:document/restore',
    {
      schema: {
        params: documentParams,
        body: writeBody('change', { required: ['version'], properties: { version: { type: 'integer', minimum: 1, maximum: 999_999_999 } } }),
        response: { 200: wrap('document', detailSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { document } = request.params as { document: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'restore_document', document, params, async () => {
          await tx.query('select mandu.restore_document($1, $2, $3)', [document, update.expectedVersion, params.version]);
          return outcomeOf(200, 'document', await documentOf(tx, document));
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // AI의 변경 요청. 요청의 내용은 올린 뒤 바뀌지 않으므로 예상 버전은 0이고, 원문이 바뀌었는지는 요청에 적힌 버전으로 DB 함수가 대조한다.
  app.get('/api/v1/document-requests/:request', { schema: { params: documentRequestParams, response: { 200: wrap('request', requestSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { request: id } = request.params as { request: string };
    return { request: await withScope(pool, { userId: user.id }, (tx) => requestOf(tx, id)) };
  });

  for (const verb of ['approve', 'reject'] as const) {
    app.post<{ Body: WriteBody<{ note?: string }> }>(
      `/api/v1/document-requests/:request/${verb}`,
      {
        schema: {
          params: documentRequestParams,
          body: writeBody('create', verb === 'reject' ? { required: ['note'], properties: { note: reasonField } } : {}),
          response: { 200: wrap('request', requestSchema) },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const { request: id } = request.params as { request: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, `${verb}_document_request`, id, params, async () => {
            await tx.query('select mandu.decide_document_request($1, $2, $3)', [id, verb === 'approve', params.note ?? '']);
            return outcomeOf(200, 'request', await requestOf(tx, id));
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }
}
