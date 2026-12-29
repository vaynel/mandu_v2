import { type Pool, ScopeError, type Transaction, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { runOperation, UUID, type WriteBody, writeBody } from '../operations.js';

// 권한은 팀장(admin)과 팀원(member) 두 가지다. 소유자(owner)는 프로젝트를 만든 사람이고 소유권 이전으로만 바뀐다.
export const ROLES = ['owner', 'admin', 'member'];
export const GRANTABLE_ROLES = ['admin', 'member'];
/** 계정의 종류. 사람 이름을 싣는 응답은 이 값을 함께 실어 AI 팀원이 한 일이 사람이 한 것처럼 보이지 않게 한다. */
export const KINDS = ['human', 'agent'];
export const kindSchema = { enum: KINDS } as const;
/** 사람 한 명: 계정 코드, 이름, 종류. */
export const personSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName', 'kind'],
  properties: { id: { type: 'string' }, displayName: { type: 'string' }, kind: kindSchema },
} as const;

// 응답 형식을 경로마다 정해 두어, 조회 결과에 다른 열이 섞여도 밖으로 나가지 않게 한다.
const userSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName', 'kind', 'isInstallAdmin', 'canCreateProjects'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    kind: kindSchema,
    isInstallAdmin: { type: 'boolean' },
    canCreateProjects: { type: 'boolean' },
  },
} as const;

export const projectSummarySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'timeZone', 'role', 'state', 'version'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    timeZone: { type: 'string' },
    role: { enum: ROLES },
    state: { enum: ['active', 'archived'] },
    version: { type: 'integer' },
  },
} as const;

const projectDetailSchema = {
  ...projectSummarySchema,
  required: [...projectSummarySchema.required, 'canLeave', 'members'],
  properties: {
    ...projectSummarySchema.properties,
    // 중앙이 모의 실행 경로를 제공할 때만 보낸다. 업무별 권한은 상태 요청에서 따로 확인한다.
    mockRuns: { type: 'boolean' },
    // 스스로 나갈 수 있는지. 소유자와 AI 팀원은 나갈 수 없다. 화면은 이 값으로만 나가기 단추를 보인다.
    canLeave: { type: 'boolean' },
    members: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'displayName', 'role', 'kind', 'managedBy'],
        properties: {
          id: { type: 'string' },
          displayName: { type: 'string' },
          role: { enum: ROLES },
          kind: kindSchema,
          // AI 팀원을 책임지는 사람. 이 프로젝트의 구성원이 아닐 수 있어 이름만 싣는다. 사람 구성원은 null.
          managedBy: {
            anyOf: [{ type: 'object', additionalProperties: false, required: ['displayName'], properties: { displayName: { type: 'string' } } }, { type: 'null' }],
          },
        },
      },
    },
  },
} as const;

const versionSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'version'],
  properties: { id: { type: 'string' }, version: { type: 'integer' } },
} as const;

export const wrap = (key: string, schema: object) => ({ type: 'object', additionalProperties: false, required: [key], properties: { [key]: schema } });
export const emptySchema = { type: 'object', additionalProperties: false, properties: {} } as const;
export const projectParams = { type: 'object', required: ['project'], properties: { project: { type: 'string', pattern: UUID } } } as const;

interface Summary {
  id: string;
  name: string;
  timeZone: string;
  role: string;
  state: string;
  version: number;
}

const SUMMARY = `select p.public_id as id, p.name, p.time_zone, m.role, p.state, p.version
  from mandu.projects p
  join mandu.memberships m on m.project_id = p.id and m.user_id = mandu.current_user_id() and m.state = 'active'`;

function toSummary(row: { id: string; name: string; time_zone: string; role: string; state: string; version: string }): Summary {
  return { id: row.id, name: row.name, timeZone: row.time_zone, role: row.role, state: row.state, version: Number(row.version) };
}

/** 내가 구성원인 프로젝트 하나의 요약. 행 보안이 구성원이 아닌 프로젝트를 걸러 낸다. */
async function summaryOf(tx: Transaction, projectRef: string): Promise<Summary> {
  const { rows } = await tx.query<Parameters<typeof toSummary>[0]>(`${SUMMARY} where p.public_id = $1`, [projectRef]);
  const row = rows[0];
  if (row === undefined) throw new ScopeError('project_not_found');
  return toSummary(row);
}

/** 내가 참여한 프로젝트. 행 보안이 구성원이 아닌 프로젝트를 걸러 낸다. */
export async function myProjects(tx: Transaction): Promise<Summary[]> {
  const { rows } = await tx.query<Parameters<typeof toSummary>[0]>(`${SUMMARY} order by p.state, p.name, p.id`);
  return rows.map(toSummary);
}

export function registerProjectRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  app.get('/api/v1/me', { schema: { response: { 200: wrap('user', userSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    return {
      user: { id: user.publicId, displayName: user.displayName, kind: user.kind, isInstallAdmin: user.isInstallAdmin, canCreateProjects: user.canCreateProjects },
    };
  });

  // 내가 참여한 프로젝트.
  app.get('/api/v1/projects', { schema: { response: { 200: wrap('projects', { type: 'array', items: projectSummarySchema }) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    return { projects: await withScope(pool, { userId: user.id }, myProjects) };
  });

  // 프로젝트 만들기. 허용된 계정인지는 DB 함수가 판단한다.
  app.post<{ Body: WriteBody<{ name: string; timeZone: string }> }>(
    '/api/v1/projects',
    {
      schema: {
        body: writeBody('create', {
          required: ['name', 'timeZone'],
          properties: { name: { type: 'string', maxLength: 200 }, timeZone: { type: 'string', minLength: 1, maxLength: 64 } },
        }),
        response: { 201: wrap('project', projectSummarySchema) },
      },
    },
    async (request, reply) => {
      const user = await requireUser(pool, config, request);
      const { update, params } = request.body;
      const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
        runOperation(tx, update, 'create_project', null, params, async () => {
          const created = await tx.query<{ id: string }>('select mandu.create_project($1, $2) as id', [params.name, params.timeZone]);
          const project = await summaryOf(tx, created.rows[0]!.id);
          return { status: 201, body: { project }, project: project.id };
        }),
      );
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  app.get('/api/v1/projects/:project', { schema: { params: projectParams, response: { 200: wrap('project', projectDetailSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const { project: projectRef } = request.params as { project: string };
    const project = await withScope(pool, { userId: user.id, project: projectRef }, async (tx) => {
      const summary = await summaryOf(tx, projectRef);
      // 구성원과, AI 팀원이면 책임지는 사람의 이름. 구성원인지는 DB 함수가 다시 판단한다.
      const { rows } = await tx.query<{ members: unknown; can_leave: boolean }>('select mandu.project_members($1) as members, mandu.can_leave_project($1) as can_leave', [
        projectRef,
      ]);
      return { ...summary, ...(config.mockRuns ? { mockRuns: true } : {}), canLeave: rows[0]!.can_leave, members: rows[0]!.members };
    });
    return { project };
  });

  // 구성원과 프로젝트 상태를 바꾸는 요청. 허용 여부와 버전 대조는 DB 함수가 한다.
  const memberParams = {
    type: 'object',
    required: ['project', 'account'],
    properties: { project: { type: 'string', pattern: UUID }, account: { type: 'string', pattern: UUID } },
  } as const;

  function change(
    path: string,
    action: string,
    options: { params?: typeof memberParams | typeof projectParams; querystring?: typeof emptySchema; body?: Parameters<typeof writeBody>[1]; result: 'version' | 'none' },
    sql: (route: { project: string; account?: string }, body: WriteBody<Record<string, string>>) => [string, unknown[]],
  ): void {
    app.post<{ Body: WriteBody<Record<string, string>> }>(
      path,
      {
        schema: {
          params: options.params ?? projectParams,
          ...(options.querystring && { querystring: options.querystring }),
          body: writeBody('change', options.body),
          response: { 200: options.result === 'version' ? wrap('project', versionSchema) : emptySchema },
        },
      },
      async (request, reply) => {
        const user = await requireUser(pool, config, request);
        const route = request.params as { project: string; account?: string };
        const { update, params } = request.body;
        const outcome = await withScope(pool, { userId: user.id, access: 'write' }, (tx) =>
          runOperation(tx, update, action, route, params, async () => {
            const [text, values] = sql(route, request.body);
            const { rows } = await tx.query<{ version: string | null }>(text, values);
            if (options.result === 'none') return { status: 200, body: {} };
            return { status: 200, body: { project: { id: route.project, version: Number(rows[0]!.version) } }, project: route.project };
          }),
        );
        return reply.code(outcome.status).send(outcome.body);
      },
    );
  }

  change('/api/v1/projects/:project/members/:account/add-my-agent', 'add_my_agent', { params: memberParams, querystring: emptySchema, result: 'version' }, (route, body) => [
    'select mandu.add_my_agent($1, $2, $3) as version',
    [route.project, route.account, body.update.expectedVersion],
  ]);
  change(
    '/api/v1/projects/:project/members/:account/role',
    'change_role',
    { params: memberParams, body: { required: ['role'], properties: { role: { type: 'string', maxLength: 32 } } }, result: 'version' },
    (route, body) => ['select mandu.change_role($1, $2, $3, $4) as version', [route.project, route.account, body.params.role, body.update.expectedVersion]],
  );
  // 소유권 이전 요청. 받는 사람이 받은 초대에서 수락해야 바뀐다.
  change('/api/v1/projects/:project/members/:account/transfer', 'offer_ownership', { params: memberParams, result: 'none' }, (route, body) => [
    'select mandu.offer_ownership($1, $2, $3)',
    [route.project, route.account, body.update.expectedVersion],
  ]);
  change('/api/v1/projects/:project/members/:account/remove', 'remove_member', { params: memberParams, result: 'version' }, (route, body) => [
    'select mandu.remove_member($1, $2, $3) as version',
    [route.project, route.account, body.update.expectedVersion],
  ]);
  change('/api/v1/projects/:project/leave', 'leave_project', { result: 'none' }, (route, body) => [
    'select mandu.leave_project($1, $2)',
    [route.project, body.update.expectedVersion],
  ]);
  change('/api/v1/projects/:project/archive', 'archive_project', { result: 'version' }, (route, body) => [
    "select mandu.set_project_state($1, 'archived', $2) as version",
    [route.project, body.update.expectedVersion],
  ]);
  change('/api/v1/projects/:project/restore', 'restore_project', { result: 'version' }, (route, body) => [
    "select mandu.set_project_state($1, 'active', $2) as version",
    [route.project, body.update.expectedVersion],
  ]);
}
