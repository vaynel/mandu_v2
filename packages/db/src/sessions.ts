import type pg from 'pg';

/* 로그인 시도와 세션. 모두 지문(SHA-256, 32바이트)으로만 찾는다. 지문은 호출하는 쪽에서 만든다. */

export interface LoginAttempt {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  deletion?: { project: string; userId: string };
}

export interface SessionUser {
  id: string;
  publicId: string;
  displayName: string;
  isInstallAdmin: boolean;
  canCreateProjects: boolean;
  /** 사람 계정인지 AI 팀원 계정인지. */
  kind: 'human' | 'agent';
}

/** 로그인 시작 시 Keycloak에서 돌아올 때 대조할 값을 10분간 보관한다. */
export async function beginLogin(pool: pg.Pool, idHash: Buffer, attempt: LoginAttempt): Promise<void> {
  await pool.query('select mandu.begin_login($1, $2, $3, $4, $5, $6, $7)', [
    idHash, attempt.state, attempt.nonce, attempt.codeVerifier, attempt.returnTo, attempt.deletion?.project, attempt.deletion?.userId,
  ]);
}

/** 보관한 시도를 꺼내면서 지운다. 없거나 만료됐거나 이미 썼으면 null. */
export async function takeLogin(pool: pg.Pool, idHash: Buffer): Promise<(LoginAttempt & { createdAt: Date }) | null> {
  const { rows } = await pool.query<{ state: string; nonce: string; code_verifier: string; return_to: string; deletion_project: string | null; reauth_user: string; created_at: Date }>(
    'select state, nonce, code_verifier, return_to, deletion_project, reauth_user, created_at from mandu.take_login($1)',
    [idHash],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    state: row.state, nonce: row.nonce, codeVerifier: row.code_verifier, returnTo: row.return_to, createdAt: row.created_at,
    ...(row.deletion_project && { deletion: { project: row.deletion_project, userId: row.reauth_user } }),
  };
}

/** 세션을 만들고 만료 시각을 돌려준다. */
export async function createSession(pool: pg.Pool, tokenHash: Buffer, userId: string, ttlSeconds: number, sealedRefresh: Buffer,
  deletion?: { project: string; authenticatedAt: Date },
): Promise<Date> {
  const { rows } = await pool.query<{ expires_at: Date }>("select mandu.create_session($1, $2, make_interval(secs => $3), $4, $5, $6) as expires_at", [
    tokenHash,
    userId,
    ttlSeconds,
    sealedRefresh,
    deletion?.project,
    deletion?.authenticatedAt,
  ]);
  const row = rows[0];
  if (row === undefined) throw new Error('create_session returned no row');
  return row.expires_at;
}

/** 유효한 세션의 계정을 돌려준다. 없거나 만료됐거나, 책임지는 사람이 없거나 정지된 AI 팀원 계정이면 null. 권한 값은 매번 현재 값이다. */
export async function findSession(pool: pg.Pool, tokenHash: Buffer): Promise<(SessionUser & { refreshDue: boolean }) | null> {
  const { rows } = await pool.query<{ user_id: string; public_id: string; display_name: string; is_install_admin: boolean; can_create_projects: boolean; kind: 'human' | 'agent'; refresh_due: boolean }>(
    'select user_id, public_id, display_name, is_install_admin, can_create_projects, kind, refresh_due from mandu.find_session($1)',
    [tokenHash],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.user_id,
    publicId: row.public_id,
    displayName: row.display_name,
    isInstallAdmin: row.is_install_admin,
    canCreateProjects: row.can_create_projects,
    kind: row.kind,
    refreshDue: row.refresh_due,
  };
}

export async function endSession(pool: pg.Pool, tokenHash: Buffer): Promise<void> {
  await pool.query('select mandu.end_session($1)', [tokenHash]);
}
