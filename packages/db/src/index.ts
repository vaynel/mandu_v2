import pg from 'pg';

export { type AccountRights, type AccountRow, createAgentAccount, listAccounts, setAccountRights, setAgentManager } from './accounts.js';
export { migrate } from './migrate.js';
export { beginLogin, createSession, endSession, findSession, type LoginAttempt, type SessionUser, takeLogin } from './sessions.js';
export {
  AGENT_TOKEN_PREFIX,
  type AgentAccount,
  type AgentTokenRow,
  agentTokenHash,
  DEFAULT_DEVICE_NAME,
  findAgentToken,
  type IssuedAgentToken,
  issueAgentToken,
  listAgentTokens,
  newAgentToken,
  revokeAgentTokens,
  writeAgentTokenFile,
} from './tokens.js';
export { DEVICE_USAGE, parseEnrollCodeArgs, runDeviceCommand, runEnrollCodeCommand } from './device-command.js';
export {
  type AgentDeviceRow,
  createEnrollmentCode,
  disconnectAgentDevice,
  type EnrolledDevice,
  ENROLLMENT_CODE_PREFIX,
  enrollmentCodeHash,
  type IssuedEnrollmentCode,
  listAgentDevices,
  newEnrollmentCode,
  parseTokenHash,
  redeemAgentEnrollment,
} from './devices.js';
export { runTokenCommand, TOKEN_USAGE, UsageError } from './token-command.js';
export type Pool = pg.Pool;

export interface PoolOptions {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** 동시에 여는 연결 수. API, 작업 큐, Keycloak의 합이 PostgreSQL 한도 안에 들어야 한다. */
  max?: number;
  applicationName?: string;
}

/** 시간 제한을 건 연결 풀을 만든다. 값을 생략하면 PGHOST 등 표준 환경 변수를 쓴다. */
export function createPool(options: PoolOptions = {}): Pool {
  const { applicationName, max, ...connection } = options;
  const pool = new pg.Pool({
    ...connection,
    max: max ?? 10,
    application_name: applicationName ?? 'mandu',
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 15_000,
  });
  // 쉬고 있던 연결이 끊기면 풀이 그 연결을 버린다. 처리기가 없으면 프로세스가 종료된다.
  pool.on('error', () => {});
  return pool;
}

export type ScopeErrorCode = 'invalid_user' | 'project_not_found';

/** 요청 범위를 적용할 수 없음. 권한이 없는 프로젝트와 없는 프로젝트를 구분하지 않는다. */
export class ScopeError extends Error {
  readonly code: ScopeErrorCode;

  constructor(code: ScopeErrorCode) {
    super(code === 'invalid_user' ? 'Request has no valid user' : 'Project not found');
    this.name = 'ScopeError';
    this.code = code;
  }
}

export interface Scope {
  /** 로그인을 검증한 사용자의 내부 번호. */
  userId: string;
  /** 대상 프로젝트의 외부 참조(UUID). 생략하면 프로젝트 밖 자료(내 계정, 참여 프로젝트 목록)만 보인다. */
  project?: string;
  /** 기본은 읽기 전용 트랜잭션. 쓰기는 명시해야 한다. */
  access?: 'read' | 'write';
  /**
   * 요청이 들어온 길. 토큰으로 인증한 워커 주소(/worker/v1)의 요청에만 'worker'를 준다.
   * 생략하면 브라우저 세션의 요청으로 본다. AI 팀원 계정은 그 길에서 읽기 전용 트랜잭션으로만 DB 함수를 부를 수 있다(mandu_private.require_user).
   */
  channel?: 'worker';
  /**
   * 요청을 보낸 서버(mandu.agent_devices)의 내부 번호. 토큰 인증이 찾은 값만 넘긴다. 요청에서 온 값을 쓰지 않는다.
   * 이 범위에서 남는 이력(mandu.task_changes, mandu.operations)에 서버가 함께 적힌다. 생략하면 비워 둔다.
   */
  deviceId?: string;
}

export interface Transaction {
  readonly userId: string;
  /** 범위에 적용한 프로젝트의 내부 번호. 프로젝트 범위가 없으면 null. */
  readonly projectId: string | null;
  query<Row extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: readonly unknown[]): Promise<pg.QueryResult<Row>>;
}

const USER_ID = /^[1-9][0-9]{0,18}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * 새 트랜잭션에 사용자와 프로젝트 범위를 적용하고 그 안에서만 조회하게 한다.
 * 범위는 트랜잭션에만 걸리므로 커밋이나 롤백과 함께 사라지고, 연결을 재사용해도 다음 요청에 남지 않는다.
 * 프로젝트는 그 사용자에게 보이는 것만 적용된다. 참여하지 않은 프로젝트는 없는 프로젝트와 똑같이 거절한다.
 */
export async function withScope<T>(pool: Pool, scope: Scope, run: (tx: Transaction) => Promise<T>): Promise<T> {
  if (!USER_ID.test(scope.userId)) throw new ScopeError('invalid_user');
  if (scope.project !== undefined && !UUID.test(scope.project)) throw new ScopeError('project_not_found');
  if (scope.deviceId !== undefined && !USER_ID.test(scope.deviceId)) throw new ScopeError('invalid_user');

  const client = await pool.connect();
  let broken: Error | undefined;
  let finished = false;
  try {
    await client.query(scope.access === 'write' ? 'begin read write' : 'begin read only');
    // 길은 요청에서 온 값이 아니라 코드에 적은 상수다. 걸지 않은 요청에는 빈 값을 걸어 좁은 쪽이 기본이 되게 한다.
    // 서버 번호도 걸지 않은 요청에는 빈 값을 건다. 앞선 요청의 값이 남지 않는다.
    await client.query(
      "select set_config('mandu.user_id', $1, true), set_config('mandu.project_id', '', true), set_config('mandu.channel', $2, true), set_config('mandu.device_id', $3, true)",
      [scope.userId, scope.channel === 'worker' ? 'worker' : '', scope.deviceId ?? ''],
    );

    let projectId: string | null = null;
    if (scope.project !== undefined) {
      const found = await client.query<{ id: string }>('select id from mandu.projects where public_id = $1', [scope.project]);
      const row = found.rows[0];
      if (row === undefined) throw new ScopeError('project_not_found');
      projectId = row.id;
      await client.query("select set_config('mandu.project_id', $1, true)", [projectId]);
    }

    const result = await run({
      userId: scope.userId,
      projectId,
      query: (text, params) => {
        // 요청이 끝난 뒤의 조회는 다음 요청의 트랜잭션에 끼어들 수 있으므로 거절한다.
        if (finished) return Promise.reject(new Error('This request scope has finished; its transaction can no longer be used'));
        return client.query(text, params === undefined ? undefined : [...params]);
      },
    });
    finished = true;
    await client.query('commit');
    return result;
  } catch (error) {
    finished = true;
    try {
      await client.query('rollback');
    } catch (rollbackError) {
      // 롤백하지 못한 연결은 범위가 남아 있을 수 있으므로 풀에 돌려주지 않고 버린다.
      broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

export interface SignedInUser {
  id: string;
  publicId: string;
  displayName: string;
  isInstallAdmin: boolean;
  canCreateProjects: boolean;
}

export interface Login {
  /** 로그인 결과를 발급한 곳. 검증을 마친 값만 넘긴다. */
  issuer: string;
  subject: string;
  displayName: string;
  email?: string;
}

/** 검증된 로그인 결과로 계정을 찾거나 새로 등록한다. 권한은 바꾸지 않는다. 정지된 계정이면 null. */
export async function signIn(pool: Pool, login: Login, expectedUserId?: string): Promise<SignedInUser | null> {
  if (expectedUserId === undefined) return registerLogin(pool, login);
  // 다른 계정으로 재인증한 경우 계정 등록과 마지막 로그인 시각 변경도 남기지 않는다.
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query('begin');
    const user = await registerLogin(client, login);
    if (user?.id !== expectedUserId) {
      await client.query('rollback');
      return null;
    }
    await client.query('commit');
    return user;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    client.release(failed);
  }
}

async function registerLogin(pool: Pool | pg.PoolClient, login: Login): Promise<SignedInUser | null> {
  const { rows } = await pool.query<{
    id: string;
    public_id: string;
    display_name: string;
    is_install_admin: boolean;
    can_create_projects: boolean;
  }>('select id, public_id, display_name, is_install_admin, can_create_projects from mandu.sign_in($1, $2, $3, $4)', [
    login.issuer,
    login.subject,
    login.displayName,
    login.email ?? null,
  ]);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.id,
    publicId: row.public_id,
    displayName: row.display_name,
    isInstallAdmin: row.is_install_admin,
    canCreateProjects: row.can_create_projects,
  };
}

/**
 * 서비스가 쓰는 DB 계정이 행 보안을 벗어날 수 없는지 확인한다. 시작할 때 한 번 부른다.
 * 슈퍼유저, 행 보안 우회 권한, Mandu 테이블 소유권 중 하나라도 있거나 행 보안이 꺼진 테이블이 있으면 거절한다.
 * 누구나 실행할 수 있게 열린 Mandu 함수가 있어도 거절한다.
 */
export async function assertAppRole(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ role: string; privileged: boolean; owns_tables: boolean; unprotected: string[]; open_functions: string[] }>(`
    select
      current_user::text as role,
      (r.rolsuper or r.rolbypassrls) as privileged,
      exists (
        select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('mandu', 'mandu_private') and pg_has_role(current_user, c.relowner, 'USAGE')
      ) as owns_tables,
      coalesce((
        select array_agg(c.relname::text order by c.relname)
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'mandu' and c.relkind in ('r', 'p') and not c.relrowsecurity
      ), '{}') as unprotected,
      coalesce((
        select array_agg(n.nspname || '.' || p.proname order by 1)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('mandu', 'mandu_private') and has_function_privilege('public', p.oid, 'execute')
      ), '{}') as open_functions
    from pg_roles r
    where r.rolname = current_user
  `);
  const row = rows[0];
  if (row === undefined) throw new Error('Cannot read the current database role');
  if (row.privileged) throw new Error(`Database role ${row.role} can bypass row security; connect as the application role`);
  if (row.owns_tables) throw new Error(`Database role ${row.role} owns Mandu tables; connect as the application role`);
  if (row.unprotected.length > 0) throw new Error(`Row security is off for: ${row.unprotected.join(', ')}`);
  if (row.open_functions.length > 0) throw new Error(`Functions executable by anyone: ${row.open_functions.join(', ')}`);
}
