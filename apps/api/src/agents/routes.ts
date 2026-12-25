import { enrollmentCodeHash, newEnrollmentCode, type Pool, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { invalidRequest } from '../errors.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';
import { emptySchema, wrap } from '../projects/routes.js';

/* 내가 책임지는 AI 팀원과 그 서버. 책임지는 사람이 브라우저 세션으로 서버를 붙이고(일회용 등록 코드) 끊는다.
   - 누구의 AI인지, 붙이고 끊을 수 있는지는 DB 함수가 판단한다. 남이 책임지는 AI는 없는 AI와 같은 거절이다.
   - 코드를 만드는 경로는 여기뿐이다. 워커 주소(/worker/v1)에는 없다. AI 팀원의 세션이나 토큰으로는 서버를 늘릴 수 없다.
   - 등록 코드의 원문은 만든 그 응답에 한 번만 싣는다. DB에는 지문만 넘기고, 요청 번호 기록(mandu.operations)에도 원문을 남기지 않는다. */

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const agentParams = { type: 'object', required: ['agent'], properties: { agent: { type: 'string', pattern: UUID } } } as const;
const enrollmentParams = { type: 'object', required: ['enrollment'], properties: { enrollment: { type: 'string', pattern: UUID } } } as const;
const deviceParams = { type: 'object', required: ['device'], properties: { device: { type: 'string', pattern: UUID } } } as const;

const deviceSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'reportedHost', 'clientVersion', 'createdAt', 'lastSeenAt', 'disconnectedAt', 'state', 'tokenExpiresAt'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    // 서버가 스스로 알려 준 값. 보여 주는 데만 쓴다.
    reportedHost: { type: 'string' },
    clientVersion: { type: 'string' },
    createdAt: { type: 'string' },
    lastSeenAt: { type: 'string' },
    disconnectedAt: nullable({ type: 'string' }),
    // live: 쓸 수 있는 토큰이 있음. expired: 끊지는 않았지만 토큰이 끝남. disconnected: 끊음.
    state: { enum: ['live', 'expired', 'disconnected'] },
    tokenExpiresAt: nullable({ type: 'string' }),
  },
} as const;

// 열린 등록 코드. 원문과 지문은 싣지 않는다.
const openEnrollmentSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'deviceName', 'deviceId', 'createdAt', 'expiresAt'],
  properties: {
    id: { type: 'string' },
    deviceName: { type: 'string' },
    // 다시 붙이는 코드이면 그 서버. 새 서버의 코드이면 null.
    deviceId: nullable({ type: 'string' }),
    createdAt: { type: 'string' },
    expiresAt: { type: 'string' },
  },
} as const;

const agentSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName', 'disabled', 'devices', 'enrollments'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    disabled: { type: 'boolean' },
    devices: { type: 'array', items: deviceSchema },
    enrollments: { type: 'array', items: openEnrollmentSchema },
  },
} as const;

const createdSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'deviceName', 'expiresAt'],
  properties: {
    id: { type: 'string' },
    deviceName: { type: 'string' },
    expiresAt: { type: 'string' },
    // 코드의 원문. 처음 처리한 응답에만 있다. 같은 요청 번호를 다시 보낸 응답에는 없다.
    code: { type: 'string' },
  },
} as const;

interface Created {
  id: string;
  deviceName: string;
  expiresAt: string;
}

export function registerAgentRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  // 내가 책임지는 AI 팀원, 그 서버와 열린 등록 코드.
  app.get('/api/v1/agents', { schema: { response: { 200: wrap('agents', { type: 'array', items: agentSchema }) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const agents = await withScope(pool, { userId: user.id }, async (tx) => (await tx.query<{ agents: unknown }>('select mandu.my_agents() as agents')).rows[0]!.agents);
    return { agents };
  });

  // 서버를 붙이는 일회용 등록 코드 만들기. 새 서버면 이름(name)을, 붙어 있는 서버를 다시 붙이면 그 서버(deviceId)를 준다.
  // 어느 계정에 붙일지는 주소의 AI와 로그인한 사람으로만 정해진다. 본문으로는 받지 않는다.
  app.post<{ Body: WriteBody<{ name?: string; deviceId?: string }> }>(
    '/api/v1/agents/:agent/enrollments',
    {
      schema: {
        params: agentParams,
        body: writeBody('create', { properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, deviceId: { type: 'string', pattern: UUID } } }),
        response: { 201: wrap('enrollment', createdSchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { agent } = request.params as { agent: string };
      const { update, params } = request.body;
      if ((params.name === undefined) === (params.deviceId === undefined)) throw invalidRequest();
      // 코드는 처음 처리할 때만 만든다. 저장하는 결과에는 넣지 않아, 재전송의 응답과 요청 번호 기록에 원문이 없다.
      let code: string | undefined;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'create_agent_enrollment', agent, params, async () => {
          const fresh = newEnrollmentCode();
          const { rows } = await tx.query<{ enrollment: Created }>('select mandu.create_agent_enrollment($1, $2, $3, $4) as enrollment', [
            agent,
            params.deviceId ?? null,
            params.name ?? null,
            enrollmentCodeHash(fresh),
          ]);
          code = fresh;
          return { status: 201, body: { enrollment: rows[0]!.enrollment } };
        }),
      );
      const { enrollment } = outcome.body as { enrollment: Created };
      return reply.code(outcome.status).send({ enrollment: code === undefined ? enrollment : { ...enrollment, code } });
    },
  );

  // 쓰지 않은 코드 취소와 서버 끊기. 새로 만드는 것이 아니고 버전도 없는 대상이라 예상 버전은 0으로 받는다(초대의 답과 같은 방식).
  for (const [path, param, action, sql] of [
    ['/api/v1/enrollments/:enrollment/cancel', 'enrollment', 'cancel_agent_enrollment', 'select mandu.cancel_agent_enrollment($1)'],
    ['/api/v1/devices/:device/disconnect', 'device', 'disconnect_agent_device', 'select mandu.disconnect_agent_device($1)'],
  ] as const) {
    app.post<{ Body: WriteBody<Record<string, never>> }>(
      path,
      { schema: { params: param === 'enrollment' ? enrollmentParams : deviceParams, body: writeBody('create'), response: { 200: emptySchema } } },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const target = (request.params as Record<string, string>)[param]!;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, request.body.update, action, target, {}, async () => {
            await tx.query(sql, [target]);
            return { status: 200, body: {} };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }
}
