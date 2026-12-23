import { type Pool, ScopeError, withScope } from '@mandu/db';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/session.js';
import type { Config } from '../config.js';
import { forbidden } from '../errors.js';

const UUID = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
const ROLES = ['owner', 'admin', 'member', 'viewer'];

// 응답 형식을 경로마다 정해 두어, 조회 결과에 다른 열이 섞여도 밖으로 나가지 않게 한다.
const userSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'displayName', 'isInstallAdmin', 'canCreateProjects'],
  properties: {
    id: { type: 'string' },
    displayName: { type: 'string' },
    isInstallAdmin: { type: 'boolean' },
    canCreateProjects: { type: 'boolean' },
  },
} as const;

const projectSummarySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'timeZone', 'role'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    timeZone: { type: 'string' },
    role: { enum: ROLES },
  },
} as const;

const projectDetailSchema = {
  ...projectSummarySchema,
  required: [...projectSummarySchema.required, 'members'],
  properties: {
    ...projectSummarySchema.properties,
    members: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'displayName', 'role'],
        properties: { id: { type: 'string' }, displayName: { type: 'string' }, role: { enum: ROLES } },
      },
    },
  },
} as const;

const wrap = (key: string, schema: object) => ({ type: 'object', additionalProperties: false, required: [key], properties: { [key]: schema } });

export function registerProjectRoutes(app: FastifyInstance, deps: { config: Config; pool: Pool }): void {
  const { config, pool } = deps;

  app.get('/api/v1/me', { schema: { response: { 200: wrap('user', userSchema) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    return {
      user: { id: user.publicId, displayName: user.displayName, isInstallAdmin: user.isInstallAdmin, canCreateProjects: user.canCreateProjects },
    };
  });

  // 내가 참여한 프로젝트. 행 보안이 구성원이 아닌 프로젝트를 걸러 낸다.
  app.get('/api/v1/projects', { schema: { response: { 200: wrap('projects', { type: 'array', items: projectSummarySchema }) } } }, async (request) => {
    const user = await requireUser(pool, config, request);
    const projects = await withScope(pool, { userId: user.id }, async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string; time_zone: string; role: string }>(
        `select p.public_id as id, p.name, p.time_zone, m.role
         from mandu.projects p
         join mandu.memberships m on m.project_id = p.id and m.user_id = mandu.current_user_id() and m.state = 'active'
         order by p.name, p.id`,
      );
      return rows.map((row) => ({ id: row.id, name: row.name, timeZone: row.time_zone, role: row.role }));
    });
    return { projects };
  });

  app.get(
    '/api/v1/projects/:project',
    {
      schema: {
        params: { type: 'object', required: ['project'], properties: { project: { type: 'string', pattern: UUID } } },
        response: { 200: wrap('project', projectDetailSchema) },
      },
    },
    async (request) => {
      const user = await requireUser(pool, config, request);
      const { project: projectRef } = request.params as { project: string };
      try {
        const project = await withScope(pool, { userId: user.id, project: projectRef }, async (tx) => {
          const found = await tx.query<{ id: string; name: string; time_zone: string; role: string }>(
            `select p.public_id as id, p.name, p.time_zone, m.role
             from mandu.projects p
             join mandu.memberships m on m.project_id = p.id and m.user_id = mandu.current_user_id() and m.state = 'active'
             where p.id = mandu.current_project_id()`,
          );
          const row = found.rows[0];
          if (row === undefined) throw new ScopeError('project_not_found');
          const members = await tx.query<{ id: string; display_name: string; role: string }>(
            `select u.public_id as id, u.display_name, m.role
             from mandu.memberships m
             join mandu.users u on u.id = m.user_id
             where m.project_id = mandu.current_project_id() and m.state = 'active'
             -- 소유자, 관리자, 구성원, 열람자 순. 같은 역할 안에서는 이름 순.
             order by array_position(array['owner', 'admin', 'member', 'viewer'], m.role), u.display_name, u.id`,
          );
          return {
            id: row.id,
            name: row.name,
            timeZone: row.time_zone,
            role: row.role,
            members: members.rows.map((member) => ({ id: member.id, displayName: member.display_name, role: member.role })),
          };
        });
        return { project };
      } catch (error) {
        // 참여하지 않은 프로젝트와 없는 프로젝트를 같은 응답으로 거절한다.
        if (error instanceof ScopeError && error.code === 'project_not_found') throw forbidden();
        throw error;
      }
    },
  );
}
