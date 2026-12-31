import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { documentFields } from '../documents/routes.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { personSchema as person, wrap } from '../projects/routes.js';

/* AI 팀원의 결정 요청. 누가 올리고 누가 답할 수 있는지는 DB 함수(024, 025)가 판단하고, 여기서는 형식을 확인해 넘긴다.
   이 파일의 경로는 사람의 답변(/api/v1)뿐이다. AI가 올리고 설명하고 거두는 경로는 worker/routes.ts에 있고, 워커 주소에는 답변 경로를 두지 않는다. */

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });

const optionSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'impact', 'reversible'],
  properties: { name: { type: 'string' }, impact: { type: 'string' }, reversible: { type: 'boolean' } },
} as const;

/** 요청에 온 답. text는 고른 선택지의 이름이거나 직접 입력한 글이다(option이 null). */
export const decisionAnswerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['option', 'text', 'comment', 'by', 'byManager', 'at'],
  properties: {
    option: nullable({ type: 'integer' }),
    text: { type: 'string' },
    comment: nullable({ type: 'string' }),
    by: nullable(person),
    // 답한 사람이 지금도 그 AI를 책임지는 사람인지. 답할 때는 언제나 책임지는 사람이었다.
    byManager: { type: 'boolean' },
    at: { type: 'string' },
  },
} as const;

const decisionProperties = {
  id: { type: 'string' },
  version: { type: 'integer' },
  state: { enum: ['open', 'clarify', 'decided', 'withdrawn', 'closed'] },
  question: { type: 'string' },
  background: { type: 'string' },
  options: { type: 'array', items: optionSchema },
  // 권장안의 순서(1부터).
  recommended: { type: 'integer' },
  recommendReason: { type: 'string' },
  blocking: { type: 'boolean' },
  dueAt: nullable({ type: 'string' }),
  deferred: { type: 'boolean' },
  requestedBy: nullable(person),
  createdAt: { type: 'string' },
  // 사람이 답할 차례가 된 때. 추가 설명이 붙으면 그때다.
  askedAt: { type: 'string' },
  closedAt: nullable({ type: 'string' }),
  // 사람의 추가 설명 요청(ask)과 AI의 설명(explain). 오간 순서대로.
  notes: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'body', 'by', 'at'],
      properties: { kind: { enum: ['ask', 'explain'] }, body: { type: 'string' }, by: nullable(person), at: { type: 'string' } },
    },
  },
  answer: nullable(decisionAnswerSchema),
  // 답할 사람의 이름. 책임지는 사람이 프로젝트를 떠났으면 null.
  answerer: nullable({ type: 'string' }),
  canAnswer: { type: 'boolean' },
  // 답하면서 프로젝트 결정 기록에 등록할 수 있는지(소유자와 팀장)와, 그렇게 등록한 문서.
  canRecord: { type: 'boolean' },
  record: nullable({ type: 'object', additionalProperties: false, required: ['id', 'title', 'retired'], properties: { id: { type: 'string' }, title: { type: 'string' }, retired: { type: 'boolean' } } }),
} as const;

// 기한을 도입하기 전에 저장한 쓰기 결과에는 이 세 필드가 없다.
const requiredDecisionFields = (fields: object) => Object.keys(fields).filter((key) => !['dueAt', 'deferred', 'now'].includes(key));

/** 업무 상세에 싣는 결정 요청. */
export const decisionSchema = { type: 'object', additionalProperties: false, required: requiredDecisionFields(decisionProperties), properties: decisionProperties } as const;

/** AI가 스스로 정한 내용과 사유. */
export const agentDecisionSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'content', 'reason', 'by', 'at'],
  properties: { id: { type: 'string' }, content: { type: 'string' }, reason: { type: 'string' }, by: nullable(person), at: { type: 'string' } },
} as const;

const pageProperties = {
  ...decisionProperties,
  now: { type: 'string' },
  project: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
  task: { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } },
} as const;
const pageSchema = { type: 'object', additionalProperties: false, required: requiredDecisionFields(pageProperties), properties: pageProperties } as const;

export const decisionParams = { type: 'object', required: ['decision'], properties: { decision: { type: 'string', pattern: UUID } } } as const;

interface DecisionPage {
  project: { id: string };
  [key: string]: unknown;
}

async function decisionOf(tx: Transaction, id: string): Promise<DecisionPage> {
  const { rows } = await tx.query<{ decision: DecisionPage }>('select mandu.decision_request($1) as decision', [id]);
  return { ...rows[0]!.decision, now: new Date().toISOString() };
}

export function registerDecisionRequestRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  app.get('/api/v1/decision-requests/:decision', { schema: { params: decisionParams, response: { 200: wrap('decision', pageSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { decision } = request.params as { decision: string };
    return { decision: await withScope(pool, { userId: user.id }, (tx) => decisionOf(tx, decision)) };
  });

  // 결정한다. 선택지의 순서(option)와 직접 입력한 글(text) 가운데 하나만 받는다. 읽은 요청의 버전을 함께 보낸다.
  // record를 주면 그 제목과 내용을 프로젝트 결정 기록에도 등록한다. 등록할 수 없는 사람이거나 한도를 넘으면 답변까지 함께 거절된다.
  app.post<{ Body: WriteBody<{ option?: number; text?: string; comment?: string; record?: { title: string; body: string } }> }>(
    '/api/v1/decision-requests/:decision/answer',
    {
      schema: {
        params: decisionParams,
        body: writeBody('change', {
          properties: {
            option: { type: 'integer', minimum: 1, maximum: 3 },
            text: { type: 'string', minLength: 1, maxLength: 2000 },
            comment: { type: 'string', maxLength: 2000 },
            record: { type: 'object', additionalProperties: false, required: ['title', 'body'], properties: documentFields },
          },
        }),
        response: { 200: wrap('decision', pageSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { decision } = request.params as { decision: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'answer_decision', decision, params, async () => {
          await tx.query('select mandu.answer_decision($1, $2, $3, $4, $5, $6)', [
            decision,
            update.expectedVersion,
            params.option ?? null,
            params.text ?? null,
            params.comment ?? null,
            params.record === undefined ? null : JSON.stringify(params.record),
          ]);
          const body = await decisionOf(tx, decision);
          return { status: 200, body: { decision: body }, project: body.project.id };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 미루거나 다시 꺼낸다. 답변과 마찬가지로 지금 책임지는 사람이 읽은 요청에만 적용한다.
  app.post<{ Body: WriteBody<{ deferred: boolean }> }>(
    '/api/v1/decision-requests/:decision/defer',
    {
      schema: {
        params: decisionParams,
        querystring: { type: 'object', additionalProperties: false, properties: {} },
        body: writeBody('change', { required: ['deferred'], properties: { deferred: { type: 'boolean' } } }),
        response: { 200: wrap('decision', pageSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { decision } = request.params as { decision: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'defer_decision', decision, params, async () => {
          await tx.query('select mandu.defer_decision($1, $2, $3)', [decision, update.expectedVersion, params.deferred]);
          const body = await decisionOf(tx, decision);
          return { status: 200, body: { decision: body }, project: body.project.id };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // 결정하기 전에 AI에게 설명을 더 청한다. 무엇이 궁금한지는 비워도 된다.
  app.post<{ Body: WriteBody<{ text?: string }> }>(
    '/api/v1/decision-requests/:decision/clarify',
    {
      schema: {
        params: decisionParams,
        body: writeBody('change', { properties: { text: { type: 'string', maxLength: 2000 } } }),
        response: { 200: wrap('decision', pageSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { decision } = request.params as { decision: string };
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'clarify_decision', decision, params, async () => {
          await tx.query('select mandu.clarify_decision($1, $2, $3)', [decision, update.expectedVersion, params.text ?? '']);
          const body = await decisionOf(tx, decision);
          return { status: 200, body: { decision: body }, project: body.project.id };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );
}
