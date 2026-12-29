import { type Pool, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { personSchema as person, projectParams, wrap } from '../projects/routes.js';
import { taskParams } from '../tasks/routes.js';

/* AI의 작업 과정을 사람에게 보여 주는 조회. 그 프로젝트의 활성 구성원인지는 DB 함수(028)가 판단한다.
   신호와 진행 상황을 받는 경로는 워커 주소에만 있다(worker/activity.ts). 사람의 경로에는 쓰기가 없다. */

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const text = { type: 'string' } as const;
const integer = { type: 'integer' } as const;
const strict = <T extends Record<string, object>>(properties: T) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties }) as const;

/** 진행 상황 한 건. 글은 AI가 쓴 것이다. */
// 이전 버전에서 저장한 요청의 재전송 응답에는 이어받기 정보가 없다.
const progressBase = strict({ done: text, remaining: text, next: text, by: nullable(person), device: nullable(text), at: text });
export const progressSchema = {
  ...progressBase,
  properties: { ...progressBase.properties, repository: nullable(text), branch: nullable(text), unpushed: nullable({ type: 'boolean' }) },
};

const sessionProperties = {
  id: text,
  agent: nullable(person),
  // 책임지는 사람이 정한 서버 이름. 세션을 구분하는 값과 호스트 이름은 싣지 않는다.
  device: nullable(text),
  tool: text,
  // attention은 저장된 상태가 아니라, 작업 중인데 30분 이상 활동이 없는 것이다.
  state: { enum: ['working', 'waiting', 'attention', 'ended'] },
  startedAt: text,
  activeAt: text,
  endedAt: nullable(text),
} as const;

const projectWorkSchema = strict({
  // 서버의 지금 시각. 화면이 지난 시간을 다시 계산할 때의 기준이다.
  now: text,
  total: integer,
  items: { type: 'array', maxItems: 50, items: strict({ ...sessionProperties, task: strict({ id: text, title: text }), progress: nullable(progressSchema) }) },
});
const taskWorkSchema = strict({
  now: text,
  sessions: { type: 'array', items: strict(sessionProperties) },
  progress: nullable(progressSchema),
  log: { type: 'array', maxItems: 50, items: strict({ kind: { enum: ['started', 'resumed', 'progress', 'ended'] }, at: text, by: nullable(person), device: nullable(text), tool: nullable(text) }) },
  logTotal: integer,
});

interface TaskWork {
  progress: unknown;
  sessions: Array<{ state: string; activeAt: string; device: string | null; agent: { displayName: string } | null; sameSource: boolean }>;
}

/** 업무 하나의 AI 작업. 사람의 경로와 워커 주소의 업무 맥락이 함께 쓴다. */
export async function taskWorkOf(tx: Transaction, task: string): Promise<TaskWork> {
  return (await tx.query<{ work: TaskWork }>('select mandu.task_agent_work($1) as work', [task])).rows[0]!.work;
}

export function registerActivityRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  // 프로젝트의 AI 작업 현황. 확인 필요가 먼저이고 끝난 것은 최근 하루만.
  app.get('/api/v1/projects/:project/agent-work', { schema: { params: projectParams, response: { 200: wrap('work', projectWorkSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project } = request.params as { project: string };
    return { work: await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ work: unknown }>('select mandu.project_agent_work($1) as work', [project])).rows[0]!.work) };
  });

  // 업무 하나의 AI 작업 상태, 진행 상황, 작업 기록.
  app.get('/api/v1/tasks/:task/agent-work', { schema: { params: taskParams, response: { 200: wrap('work', taskWorkSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { task } = request.params as { task: string };
    return { work: await withScope(pool, { userId: user.id }, (tx) => taskWorkOf(tx, task)) };
  });
}
