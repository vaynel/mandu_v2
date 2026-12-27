import pg from 'pg';

/* 설치 운영자가 하는 계정 관리. 테이블을 소유한 마이그레이션 계정으로만 실행된다.
   앱 계정에는 users 테이블 쓰기 권한이 없어 API로는 이 값을 바꿀 수 없다. */

export interface AccountRow {
  /** 계정 코드(외부 참조). 사용자가 자기 화면에서 확인해 운영자에게 알려 준다. */
  id: string;
  displayName: string;
  canCreateProjects: boolean;
  isInstallAdmin: boolean;
  disabled: boolean;
  lastLoginAt: Date | null;
  /** 사람 계정인지 AI 팀원 계정인지. */
  kind: 'human' | 'agent';
  /** AI 팀원 계정을 책임지는 사람의 이름. 사람 계정이거나 아직 정하지 않았으면 null. */
  managedBy: string | null;
}

export interface AccountRights {
  canCreateProjects?: boolean;
  isInstallAdmin?: boolean;
  disabled?: boolean;
}

async function connected<T>(connection: pg.ClientConfig, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ ...connection, application_name: 'mandu-admin' });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export function listAccounts(connection: pg.ClientConfig = {}): Promise<AccountRow[]> {
  return connected(connection, async (client) => {
    const { rows } = await client.query<{
      id: string;
      display_name: string;
      can_create_projects: boolean;
      is_install_admin: boolean;
      disabled: boolean;
      last_login_at: Date | null;
      kind: 'human' | 'agent';
      managed_by: string | null;
    }>(
      `select u.public_id as id, u.display_name, u.can_create_projects, u.is_install_admin, u.disabled_at is not null as disabled, u.last_login_at,
              u.kind, (select m.display_name from mandu.users m where m.id = u.managed_by) as managed_by
       from mandu.users u order by u.created_at, u.id`,
    );
    return rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      canCreateProjects: row.can_create_projects,
      isInstallAdmin: row.is_install_admin,
      disabled: row.disabled,
      lastLoginAt: row.last_login_at,
      kind: row.kind,
      managedBy: row.managed_by,
    }));
  });
}

/** 넘긴 항목만 바꾼다. 계정을 정지하면 그 계정의 세션을 지우고 보낸 초대를 닫는다. */
export function setAccountRights(connection: pg.ClientConfig, accountId: string, rights: AccountRights): Promise<void> {
  return connected(connection, async (client) => {
    await client.query('begin');
    try {
      // AI 팀원 계정에는 설치 관리 권한과 프로젝트 생성 권한을 줄 수 없다. DB의 제약도 같은 것을 막는다.
      if (rights.canCreateProjects === true || rights.isInstallAdmin === true) {
        const found = await client.query<{ kind: string }>('select kind from mandu.users where public_id = $1 for update', [accountId]);
        if (found.rows[0]?.kind === 'agent') throw new Error('An AI teammate account cannot be given these rights');
      }
      const { rows } = await client.query<{ id: string }>(
        `update mandu.users set
           can_create_projects = coalesce($2, can_create_projects),
           is_install_admin = coalesce($3, is_install_admin),
           disabled_at = case when $4::boolean is null then disabled_at when $4 then coalesce(disabled_at, now()) else null end
         where public_id = $1
         returning id`,
        [accountId, rights.canCreateProjects ?? null, rights.isInstallAdmin ?? null, rights.disabled ?? null],
      );
      const row = rows[0];
      if (row === undefined) throw new Error('No such account');
      if (rights.disabled === true) {
        await client.query('delete from mandu.sessions where user_id = $1', [row.id]);
        // 정지된 계정이 보낸 초대는 더 쓸 수 없게 닫는다.
        await client.query("update mandu.invitations set state = 'canceled', closed_at = now() where invited_by = $1 and state = 'open'", [row.id]);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  });
}

/** 이 설치의 운영자가 만든 AI 팀원 계정의 발급자. 로그인 서버의 사람 계정과 섞이지 않는다. */
const AGENT_ISSUER = 'urn:mandu:dev-host:agent';

/**
 * AI 팀원 계정을 책임지는 사람과 함께 만들고 계정 코드를 돌려준다. 세션과 토큰은 만들지 않는다.
 * 같은 이름의 계정이 이미 있으면 바꾸지 않고 오류를 낸다. 만들어도 초대받기 전에는 어떤 프로젝트도 보이지 않는다.
 */
export function createAgentAccount(connection: pg.ClientConfig, name: string, displayName: string, managerId: string): Promise<string> {
  // 이름은 명령에서 계정을 가리키고 토큰 파일의 이름에 들어간다.
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) throw new Error('이름은 영문 소문자로 시작하고 영문 소문자, 숫자, 하이픈만 32자까지 씁니다.');
  const label = displayName.trim();
  if (label === '' || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error('표시 이름은 1자에서 80자로 적습니다.');
  return connected(connection, async (client) => {
    // 화면에서 다른 이름과 구분되지 않는 이름을 만들지 못하게, 보이지 않는 문자가 있으면 거절한다. 목록은 문서와 결정 요청의 것과 같다.
    const { rows: seen } = await client.query<{ hidden: boolean }>('select mandu_private.strip_hidden($1) <> $1 as hidden', [label]);
    if (seen[0]!.hidden) throw new Error('표시 이름에 보이지 않는 문자가 있습니다. 직접 입력해 주세요.');
    const { rows: managers } = await client.query<{ id: string }>("select id from mandu.users where public_id::text = $1 and kind = 'human' and disabled_at is null", [managerId]);
    if (managers[0] === undefined) throw new Error('책임지는 사람의 계정 코드가 맞지 않습니다. 정지되지 않은 사람 계정이어야 합니다.');
    const { rows } = await client.query<{ public_id: string }>(
      `insert into mandu.users (issuer, subject, display_name, kind, managed_by) values ($1, $2, $3, 'agent', $4)
       on conflict (issuer, subject) do nothing returning public_id`,
      [AGENT_ISSUER, name, label, managers[0].id],
    );
    if (rows[0] === undefined) throw new Error('같은 이름의 AI 팀원 계정이 이미 있습니다. 바꾸지 않았습니다. 목록은 accounts 명령으로 봅니다.');
    return rows[0].public_id;
  });
}

/**
 * AI 팀원 계정을 책임지는 사람을 정한다. 책임지는 사람이 없거나 정지된 AI 계정은 모든 요청이 거절된다.
 * 대상은 AI 계정, 책임지는 사람은 정지되지 않은 사람 계정이어야 한다.
 * 책임지는 사람을 다른 사람으로 바꾸면 그 계정의 서버를 모두 끊고(토큰 회수), 열린 등록 코드를 취소하고, 세션을 지운다. 새 책임자가 서버를 다시 붙인다.
 */
export function setAgentManager(connection: pg.ClientConfig, agentId: string, managerId: string): Promise<void> {
  return connected(connection, async (client) => {
    await client.query('begin');
    try {
      const manager = await client.query<{ id: string }>("select id from mandu.users where public_id = $1 and kind = 'human' and disabled_at is null for share", [managerId]);
      const managerRow = manager.rows[0];
      if (managerRow === undefined) throw new Error('The manager must be an active human account');
      const agent = await client.query<{ id: string; managed_by: string | null }>("select id, managed_by from mandu.users where public_id = $1 and kind = 'agent' for update", [agentId]);
      const agentRow = agent.rows[0];
      if (agentRow === undefined) throw new Error('No such AI teammate account');
      await client.query('update mandu.users set managed_by = $2 where id = $1', [agentRow.id, managerRow.id]);
      if (agentRow.managed_by !== null && agentRow.managed_by !== managerRow.id) {
        // 책임지는 사람이 바뀌면 전 책임자의 환경에 남은 서버, 토큰, 등록 코드, 세션으로 새 책임자의 이름 아래 쓰지 못하게 모두 끝낸다.
        await client.query('select mandu_private.disconnect_agent_devices($1)', [agentRow.id]);
        await client.query('delete from mandu.sessions where user_id = $1', [agentRow.id]);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  });
}
