import { type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { projectParams, wrap } from './routes.js';

/* 프로젝트의 대시보드 요약. 구성원인지와 무엇이 내가 처리할 것인지는 DB 함수(mandu.project_dashboard)가 내 결정함과 같은 기준으로 판단한다.
   AI 작업 현황은 여기에 싣지 않는다. 화면이 따로 읽어, 한쪽을 읽지 못해도 다른 쪽은 보인다. */

const text = { type: 'string' } as const;
const count = { type: 'integer', minimum: 0 } as const;
const strict = <T extends Record<string, object>>(properties: T) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties }) as const;
const recent = { type: 'array', maxItems: 3, items: strict({ id: text, title: text, at: text }) } as const;

const dashboardSchema = strict({
  // 내가 처리할 것. id는 눌러서 갈 곳(결정 요청, 문서 변경 요청, 업무)의 식별자다.
  inbox: strict({ total: count, items: { type: 'array', maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['kind', 'id', 'title'], properties: { kind: { enum: ['decision', 'document', 'review', 'request'] }, id: text, title: text, dueAt: text } } } }),
  // 상위 업무만 센다. 취소한 것은 없다.
  tasks: strict({ todo: count, active: count, review: count, done: count }),
  recentDone: recent,
  recentDecisions: recent,
  // dueIn은 마감까지 남은 날이다. 지났으면 음수, 3일보다 멀거나 마감이 없으면 null.
  watch: strict({ total: count, items: { type: 'array', maxItems: 50, items: strict({ id: text, title: text, dueIn: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, onHold: { type: 'boolean' }, waitingOn: count }) } }),
});

export function registerDashboardRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  app.get('/api/v1/projects/:project/dashboard', { schema: { params: projectParams, response: { 200: wrap('dashboard', dashboardSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params as { project: string };
    return { dashboard: await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ dashboard: unknown }>('select mandu.project_dashboard($1) as dashboard', [project])).rows[0]!.dashboard) };
  });
}
