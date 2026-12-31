import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { documentRequestItem, documentRequestSummary } from '../documents/routes.js';
import { personSchema as person, wrap } from '../projects/routes.js';

/* 내 결정함. 무엇이 내가 처리할 것인지는 DB 함수(mandu.my_decisions)가 업무 상세와 같은 기준으로 판단하고,
   여기서는 로그인한 사용자의 범위로 불러 정해 둔 형식만 내보낸다. */

/** 묶음마다 한 번에 싣는 줄 수의 상한. 넘친 만큼은 total로만 알린다. */
export const DECISION_LIMIT = 100;

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });

const itemSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'project', 'task', 'step', 'owner', 'by', 'at'],
  properties: {
    // 줄을 구분하는 값. 리뷰는 업무, 수정 요청과 결정 요청은 그 요청의 식별자다.
    id: { type: 'string' },
    project: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
    task: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'parentTitle'],
      properties: { id: { type: 'string' }, title: { type: 'string' }, parentTitle: nullable({ type: 'string' }) },
    },
    // 업무가 지금 있는 단계. 시작 전이면 null.
    step: nullable({ type: 'object', additionalProperties: false, required: ['key', 'label'], properties: { key: { type: 'string' }, label: { type: 'string' } } }),
    owner: nullable(person),
    // 리뷰로 넘긴 사람 또는 수정이나 결정을 요청한 쪽.
    by: nullable(person),
    // 리뷰로 넘어온 시각 또는 요청한 시각.
    at: { type: 'string' },
  },
} as const;

export const decisionGroupSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['total', 'items'],
  // total이 items의 수보다 크면 넘친 것이다.
  properties: { total: { type: 'integer' }, items: { type: 'array', maxItems: DECISION_LIMIT, items: itemSchema } },
} as const;

// 결정 요청의 한 줄. 다른 묶음의 줄에 질문과 권장안, 작업이 멈췄는지를 더한다.
const requestItemSchema = {
  ...itemSchema,
  required: [...itemSchema.required, 'question', 'recommended', 'blocking', 'dueAt'],
  properties: { ...itemSchema.properties, dueAt: nullable({ type: 'string' }), question: { type: 'string' }, recommended: { type: 'string' }, blocking: { type: 'boolean' } },
} as const;

// 문서 변경 요청의 한 줄. 업무에 속하지 않는다. 공통 규칙의 요청이면 project가 null이다.
const documentItemSchema = {
  ...documentRequestItem,
  required: [...documentRequestItem.required, 'project'],
  properties: { ...documentRequestSummary, project: nullable(itemSchema.properties.project) },
} as const;

const requestGroup = { ...decisionGroupSchema, properties: { ...decisionGroupSchema.properties, items: { type: 'array', maxItems: DECISION_LIMIT, items: requestItemSchema } } } as const;

const decisionsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['now', 'decision', 'deferred', 'document', 'review', 'request', 'sent'],
  properties: {
    now: { type: 'string' },
    decision: requestGroup,
    deferred: requestGroup,
    document: { ...decisionGroupSchema, properties: { ...decisionGroupSchema.properties, items: { type: 'array', maxItems: DECISION_LIMIT, items: documentItemSchema } } },
    review: decisionGroupSchema,
    request: decisionGroupSchema,
    sent: decisionGroupSchema,
  },
} as const;

const countSchema = { type: 'object', additionalProperties: false, required: ['count'], properties: { count: { type: 'integer' } } } as const;

export function registerDecisionRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  // 내가 답할 AI의 결정 요청, 내가 승인하거나 반려할 문서 변경 요청, 내가 처리할 리뷰와 수정 요청, 그리고 내가 올려 답을 기다리는 요청. 참여 중인 모든 프로젝트에서 모은다.
  app.get('/api/v1/decisions', { schema: { response: { 200: wrap('decisions', decisionsSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const decisions = await withScope(pool, { userId: user.id }, async (tx) => {
      return (await tx.query<{ decisions: object }>('select mandu.my_decisions($1) as decisions', [DECISION_LIMIT])).rows[0]!.decisions;
    });
    return { decisions: { ...decisions, now: new Date().toISOString() } };
  });

  // 위쪽 줄에 보일 개수만. 화면을 옮길 때마다 부르므로 줄의 내용은 싣지 않는다.
  app.get('/api/v1/decisions/count', { schema: { response: { 200: countSchema } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const count = await withScope(pool, { userId: user.id }, async (tx) => {
      return (await tx.query<{ count: number }>('select mandu.my_decision_count() as count')).rows[0]!.count;
    });
    return { count };
  });
}
