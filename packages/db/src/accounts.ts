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
    }>(
      `select public_id as id, display_name, can_create_projects, is_install_admin, disabled_at is not null as disabled, last_login_at
       from mandu.users order by created_at, id`,
    );
    return rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      canCreateProjects: row.can_create_projects,
      isInstallAdmin: row.is_install_admin,
      disabled: row.disabled,
      lastLoginAt: row.last_login_at,
    }));
  });
}

/** 넘긴 항목만 바꾼다. 계정을 정지하면 그 계정의 세션을 지우고 보낸 초대를 닫는다. */
export function setAccountRights(connection: pg.ClientConfig, accountId: string, rights: AccountRights): Promise<void> {
  return connected(connection, async (client) => {
    await client.query('begin');
    try {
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
