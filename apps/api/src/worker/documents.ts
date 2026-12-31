import { myPersonaSchema } from '../projects/personas.js';
import type { Transaction } from '@mandu/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DOCUMENT_KINDS, documentFields, documentOf, requestOf, documentParams, documentRequestParams, documentRequestSummary, documentSummary, outcomeOf, reasonField } from '../documents/routes.js';
import { type Outcome, type WriteBody, writeBody } from '../operations.js';
import { personSchema as person, projectParams, wrap } from '../projects/routes.js';

/* 워커 주소의 문서 경로. AI가 문서를 읽고, 참고 문서를 등록하고 고치고, 규칙과 결정의 변경을 요청하고 거둔다.
   승인, 반려, 폐지, 복원 경로는 두지 않는다. 사람이 브라우저 세션으로만 한다. DB 함수도 AI 계정을 거절한다. */

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const text = { type: 'string' } as const;
const strict = <T extends Record<string, object>>(properties: T) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties }) as const;
const integer = { type: 'integer' } as const;

// 전체 내용이 실리는 규칙이나 결정 한 건. approvedByManager는 승인한 사람이 이 AI를 지금 책임지는 사람인지다.
const entry = strict({ id: text, title: text, body: text, version: integer, approvedBy: nullable(person), approvedByManager: { type: 'boolean' }, at: text });

/** 업무 맥락에 함께 싣는 규칙, 결정 기록과 참고 문서의 제목. */
export const guidanceSchema = strict({
  persona: myPersonaSchema,
  rules: { type: 'array', items: entry },
  common: { type: 'array', items: entry },
  decisions: strict({ total: integer, items: { type: 'array', items: entry } }),
  references: strict({ total: integer, items: { type: 'array', items: strict({ id: text, title: text, byAgent: { type: 'boolean' }, at: text }) } }),
});

export async function guidanceOf(tx: Transaction, project: string): Promise<unknown> {
  return (await tx.query<{ guidance: unknown }>("select mandu.project_guidance($1) || jsonb_build_object('persona', mandu.my_persona($1)) as guidance", [project])).rows[0]!.guidance;
}

/** 답을 기다리는 내 변경 요청과 최근에 온 답. */
export const documentAskedSchema = strict(documentRequestSummary);
export const documentAnsweredSchema = strict({ ...documentRequestSummary, state: { enum: ['approved', 'rejected'] }, decidedBy: nullable(person), note: nullable(text), decidedAt: text });

const pageSchema = strict({ documents: { type: 'array', maxItems: 100, items: strict(documentSummary) }, total: integer, limit: integer, offset: integer });
const documentSchema = strict({ ...documentSummary, body: text, approvedByManager: { type: 'boolean' }, project: nullable(strict({ id: text, name: text })), canEdit: { type: 'boolean' } });
const requestedSchema = strict({ requestId: text });
const noQuery = { type: 'object', additionalProperties: false, properties: {} } as const;

export interface WorkerAccess {
  read<T>(request: FastifyRequest, run: (tx: Transaction) => Promise<T>): Promise<T>;
  write<P>(request: FastifyRequest, action: string, target: unknown, body: WriteBody<P>, run: (tx: Transaction) => Promise<Outcome>): Promise<Outcome>;
}

export function registerWorkerDocumentRoutes(worker: FastifyInstance, { read, write }: WorkerAccess): void {
  worker.get(
    '/worker/v1/projects/:project/documents',
    {
      schema: {
        params: projectParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { kind: { enum: DOCUMENT_KINDS }, limit: { type: 'string', pattern: '^([1-9][0-9]?|100)$' }, offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})$' } },
        },
        response: { 200: pageSchema },
      },
    },
    async (request) => {
      const { project } = request.params as { project: string };
      const query = request.query as { kind?: string; limit?: string; offset?: string };
      const page = await read(request, async (tx) => {
        const { rows } = await tx.query<{ page: { items: unknown[]; total: number; limit: number; offset: number } }>('select mandu.project_document_page($1, $2, $3, $4) as page', [
          project,
          query.kind ?? null,
          Number(query.limit ?? '50'),
          Number(query.offset ?? '0'),
        ]);
        return rows[0]!.page;
      });
      return { documents: page.items, total: page.total, limit: page.limit, offset: page.offset };
    },
  );

  worker.get('/worker/v1/documents/:document', { schema: { params: documentParams, querystring: noQuery, response: { 200: wrap('document', documentSchema) } } }, async (request) => {
    const { document } = request.params as { document: string };
    return { document: await read(request, (tx) => documentOf(tx, document)) };
  });

  // 참고 문서의 등록과 수정. 다른 종류는 여기서 받지 않는다. 사람이 쓰거나 승인한 참고 문서의 수정은 DB 함수가 변경 요청으로 하라고 거절한다.
  worker.post<{ Body: WriteBody<{ title: string; body: string }> }>(
    '/worker/v1/projects/:project/documents',
    { schema: { params: projectParams, querystring: noQuery, body: writeBody('create', { required: ['title', 'body'], properties: documentFields }), response: { 201: wrap('document', documentSchema) } } },
    async (request, reply) => {
      const { project } = request.params as { project: string };
      const { title, body } = request.body.params;
      const outcome = await write(request, 'create_document', project, request.body, async (tx) => {
        const { rows } = await tx.query<{ id: string }>("select mandu.create_document($1, 'reference', $2, $3) as id", [project, title, body]);
        return outcomeOf(201, 'document', await documentOf(tx, rows[0]!.id));
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
  worker.patch<{ Body: WriteBody<{ title: string; body: string; reason?: string }> }>(
    '/worker/v1/documents/:document',
    {
      schema: {
        params: documentParams,
        querystring: noQuery,
        body: writeBody('change', { required: ['title', 'body'], properties: { ...documentFields, reason: reasonField } }),
        response: { 200: wrap('document', documentSchema) },
      },
    },
    async (request, reply) => {
      const { document } = request.params as { document: string };
      const { update, params } = request.body;
      const outcome = await write(request, 'update_document', document, request.body, async (tx) => {
        await tx.query('select mandu.update_document($1, $2, $3, $4, $5)', [document, update.expectedVersion, params.title, params.body, params.reason ?? '']);
        return outcomeOf(200, 'document', await documentOf(tx, document));
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 새 작업 규칙이나 결정 기록의 등록 요청.
  worker.post<{ Body: WriteBody<{ kind: string; title: string; body: string; reason: string }> }>(
    '/worker/v1/projects/:project/document-requests',
    {
      schema: {
        params: projectParams,
        querystring: noQuery,
        body: writeBody('create', { required: ['kind', 'title', 'body', 'reason'], properties: { kind: { enum: ['rule', 'decision', 'reference'] }, ...documentFields, reason: reasonField } }),
        response: { 201: requestedSchema },
      },
    },
    async (request, reply) => {
      const { project } = request.params as { project: string };
      const { kind, title, body, reason } = request.body.params;
      const outcome = await write(request, 'request_new_document', project, request.body, async (tx) => {
        const { rows } = await tx.query<{ id: string }>('select mandu.request_new_document($1, $2, $3, $4, $5) as id', [project, kind, title, body, reason]);
        return { status: 201, body: { requestId: rows[0]!.id }, project };
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
  // 새 공통 규칙의 등록 요청. 받는 사람은 이 AI를 지금 책임지는 사람으로만 정해진다.
  worker.post<{ Body: WriteBody<{ title: string; body: string; reason: string }> }>(
    '/worker/v1/common-rules/requests',
    { schema: { querystring: noQuery, body: writeBody('create', { required: ['title', 'body', 'reason'], properties: { ...documentFields, reason: reasonField } }), response: { 201: requestedSchema } } },
    async (request, reply) => {
      const { title, body, reason } = request.body.params;
      const outcome = await write(request, 'request_common_rule', null, request.body, async (tx) => {
        const { rows } = await tx.query<{ id: string }>("select mandu.request_new_document(null, 'common', $1, $2, $3) as id", [title, body, reason]);
        return { status: 201, body: { requestId: rows[0]!.id } };
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
  // 있는 문서의 변경이나 폐지 요청. 읽은 문서의 버전을 함께 보낸다.
  worker.post<{ Body: WriteBody<{ action: string; title?: string; body?: string; reason: string }> }>(
    '/worker/v1/documents/:document/requests',
    {
      schema: {
        params: documentParams,
        querystring: noQuery,
        body: writeBody('change', { required: ['action', 'reason'], properties: { action: { enum: ['edit', 'retire'] }, ...documentFields, reason: reasonField } }),
        response: { 201: requestedSchema },
      },
    },
    async (request, reply) => {
      const { document } = request.params as { document: string };
      const { update, params } = request.body;
      const outcome = await write(request, 'request_document_change', document, request.body, async (tx) => {
        const { rows } = await tx.query<{ id: string }>('select mandu.request_document_change($1, $2, $3, $4, $5, $6) as id', [
          document,
          update.expectedVersion,
          params.action,
          params.title ?? null,
          params.body ?? null,
          params.reason,
        ]);
        const { project } = await documentOf(tx, document);
        return { status: 201, body: { requestId: rows[0]!.id }, ...(project === null ? {} : { project: project.id }) };
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
  // 답이 오기 전에 자기 요청 거두기.
  worker.post<{ Body: WriteBody<Record<string, never>> }>(
    '/worker/v1/document-requests/:request/withdraw',
    { schema: { params: documentRequestParams, querystring: noQuery, body: writeBody('create'), response: { 200: requestedSchema } } },
    async (request, reply) => {
      const { request: id } = request.params as { request: string };
      const outcome = await write(request, 'withdraw_document_request', id, request.body, async (tx) => {
        await tx.query('select mandu.withdraw_document_request($1)', [id]);
        const { project } = await requestOf(tx, id);
        return { status: 200, body: { requestId: id }, ...(project && { project: project.id }) };
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
}
