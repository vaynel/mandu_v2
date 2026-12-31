import { myPersonaSchema } from '../projects/personas.js';
import type { Transaction } from '@mandu/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { progressSchema, taskWorkOf } from '../activity/routes.js';
import { invalidRequest } from '../errors.js';
import { UUID, type WriteBody, writeBody } from '../operations.js';
import { taskParams } from '../tasks/routes.js';
import type { WorkerAccess } from './documents.js';

/* 워커 주소의 작업 과정 경로. `mandu hook`이 신호를 보내고 대화를 시작할 때의 요약을 읽는다. `mandu mcp`가 진행 상황을 적는다.
   - 신호의 본문에는 여기 적은 칸만 받는다. 대화, 명령, 파일 이름, 폴더 같은 칸이 실려 오면 거절한다.
   - 신호의 값은 권한의 근거가 아니다. 계정과 서버는 토큰 인증이 찾은 값이고, 업무에 이을 수 있는지는 DB 함수(028)가 다시 판단한다.
   - 신호는 요청 번호를 쓰지 않는다. 같은 신호가 다시 와도 결과가 같고, 요청 기록(mandu.operations)에 쌓지 않으려는 것이다.
   - 훅이 부르는 두 경로(hookSignal)는 요청 수를 도구와 따로 센다(worker/routes.ts). 활동 신호가 도구 쓰기의 한도를 쓰지 않는다. */

declare module 'fastify' {
  interface FastifyContextConfig {
    /** 훅이 부르는 경로. 요청 수를 도구의 한도가 아니라 신호의 한도로 센다. */
    hookSignal?: boolean;
  }
}

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const text = { type: 'string' } as const;
const strict = <T extends Record<string, object>>(properties: T) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties }) as const;
/** 세션을 구분하는 값: 보낸 서버의 열쇠로 만든 32바이트를 base64url로 적은 43자. 도구의 세션 번호는 이 모양이 아니라 받지 않는다. */
const sessionKey = { type: 'string', pattern: '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' } as const;

const signalBody = {
  type: 'object',
  additionalProperties: false,
  required: ['session', 'tool', 'signal', 'at'],
  properties: {
    session: sessionKey,
    // 화면에 보이는 데만 쓴다. DB의 제약(029)과 apps/worker/src/ai-tools.ts의 목록과 같다.
    tool: { enum: ['claude-code', 'codex', 'antigravity'] },
    signal: { enum: ['link', 'activity', 'stop', 'end'] },
    // 2000년대의 UTC 시각만 받는다. 넓게 받으면 DB의 범위를 벗어난 시각이 서버 오류가 된다.
    at: { type: 'string', format: 'date-time', pattern: '^20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z$' },
    // link일 때만: 쓰기를 한 자기 업무.
    taskId: { type: 'string', pattern: UUID },
  },
} as const;

const conversation = { state: { enum: ['working', 'waiting', 'attention'] }, activeAt: text, device: nullable(text), agent: nullable(text) };
export const sessionsSchema = { type: 'array', items: strict({ ...conversation, sameSource: { type: 'boolean' } }) };

const activeWorkSchema = strict({
  total: { type: 'integer' },
  items: {
    type: 'array',
    maxItems: 5,
    items: strict({
      id: text,
      title: text,
      // 이 대화가 지금 이어져 있는 업무인지.
      here: { type: 'boolean' },
      persona: myPersonaSchema,
      project: strict({ id: text, name: text }),
      step: nullable(text),
      progress: nullable(progressSchema),
      // 다른 대화가 이 업무에 이어져 있으면 그 상태와 서버.
      others: { type: 'array', items: strict(conversation) },
    }),
  },
});

// PostgreSQL text에 넣을 수 없는 NUL과 전송 중 대체 문자로 바뀌는 짝 없는 서로게이트를 먼저 거절한다.
const handoffName = { type: 'string', minLength: 1, pattern: '^[^\\u0000\\uD800-\\uDFFF]*$' } as const;
const maxProgress = { done: 2000, remaining: 2000, next: 1000 } as const;

export interface ActivityAccess extends WorkerAccess {
  /** 요청 번호 없이 쓰는 트랜잭션. 신호에만 쓴다. */
  signal<T>(request: FastifyRequest, run: (tx: Transaction) => Promise<T>): Promise<T>;
}

export function registerWorkerActivityRoutes(worker: FastifyInstance, { read, write, signal }: ActivityAccess): void {
  worker.post<{ Body: { session: string; tool: string; signal: string; at: string; taskId?: string } }>(
    '/worker/v1/agent-signals',
    {
      config: { hookSignal: true },
      schema: {
        querystring: strict({}),
        body: signalBody,
        response: { 200: strict({ taskId: nullable(text), progressDue: { type: 'boolean' } }) },
      },
    },
    async (request) => {
      const { session, tool, signal: kind, at, taskId } = request.body;
      if ((kind === 'link') !== (taskId !== undefined)) throw invalidRequest();
      return signal(request, async (tx) => {
        const { rows } = await tx.query<{ result: unknown }>('select mandu.agent_signal($1, $2, $3, $4, $5) as result', [Buffer.from(session, 'base64url'), tool, kind, at, taskId ?? null]);
        return rows[0]!.result;
      });
    },
  );

  // 대화를 시작한 AI에게 줄 요약: 내 진행 중 업무와 진행 상황, 다른 대화가 하는지.
  // 읽기지만 세션을 구분하는 값이 주소와 기록에 남지 않게 본문으로 받는다. 이어진 적이 없는 대화는 그 값을 보내지 않는다.
  worker.post<{ Body: { session?: string } }>(
    '/worker/v1/active-work',
    {
      config: { hookSignal: true },
      schema: { querystring: strict({}), body: { type: 'object', additionalProperties: false, properties: { session: sessionKey } }, response: { 200: strict({ work: activeWorkSchema }) } },
    },
    async (request) => {
      const { session } = request.body;
      return read(request, async (tx) => ({
        work: (await tx.query<{ work: unknown }>('select mandu.my_active_work($1) as work', [session === undefined ? null : Buffer.from(session, 'base64url')])).rows[0]!.work,
      }));
    },
  );

  // 진행 상황 남기기. 업무의 버전을 올리지 않으므로 예상 버전은 0이다. 응답에는 방금 남긴 것만 싣는다.
  worker.post<{ Body: WriteBody<{ done: string; remaining: string; next: string; repository?: string; branch?: string; unpushed?: boolean }> }>(
    '/worker/v1/tasks/:task/progress',
    {
      schema: {
        params: taskParams,
        querystring: strict({}),
        body: writeBody('create', {
          required: ['done', 'remaining', 'next'],
          properties: {
            ...Object.fromEntries(Object.entries(maxProgress).map(([key, maxLength]) => [key, { type: 'string', maxLength }])),
            repository: { ...handoffName, maxLength: 140 },
            branch: { ...handoffName, maxLength: 200 },
            unpushed: { type: 'boolean' },
          },
        }),
        response: { 201: strict({ progress: progressSchema }) },
      },
    },
    async (request, reply) => {
      const { task } = request.params as { task: string };
      const { done, remaining, next, repository, branch, unpushed } = request.body.params;
      const outcome = await write(request, 'record_progress', task, request.body, async (tx) => {
        const { rows } = await tx.query<{ project: string }>('select mandu.record_progress($1, $2, $3, $4, $5, $6, $7) as project', [task, done, remaining, next, repository ?? null, branch ?? null, unpushed ?? null]);
        return { status: 201, body: { progress: (await taskWorkOf(tx, task)).progress }, project: rows[0]!.project };
      });
      return reply.code(outcome.status).send(outcome.body);
    },
  );
}
