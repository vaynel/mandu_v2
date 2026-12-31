import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { agentTokenHash, newAgentToken, type Pool } from '@mandu/db';
import { apiServerEnv } from './env.js';

/* 시험 자료를 넣는 도우미. 테이블을 소유한 마이그레이션 계정의 연결(owner)로만 쓴다. */

export interface SeededProject {
  id: string;
  publicId: string;
  name: string;
}

export async function addUser(owner: Pool, label: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    'insert into mandu.users (issuer, subject, display_name) values ($1, $2, $3) returning id',
    ['https://login.test/realms/mandu', randomUUID(), label],
  );
  return rows[0]!.id;
}

/** 프로젝트와 소유자 구성원을 한 트랜잭션에서 넣는다. members는 사용자 번호별 역할이다. */
export async function addProject(owner: Pool, name: string, ownerId: string, members: Record<string, string> = {}): Promise<SeededProject> {
  const client = await owner.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string; public_id: string }>(
      "insert into mandu.projects (name, time_zone, owner_id) values ($1, 'Asia/Seoul', $2) returning id, public_id",
      [name, ownerId],
    );
    const project = rows[0]!;
    await client.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'owner')", [project.id, ownerId]);
    for (const [userId, role] of Object.entries(members)) {
      await client.query('insert into mandu.memberships (project_id, user_id, role) values ($1, $2, $3)', [project.id, userId, role]);
    }
    await client.query('commit');
    return { id: project.id, publicId: project.public_id, name };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

export async function removeMember(owner: Pool, projectId: string, userId: string): Promise<void> {
  await owner.query("update mandu.memberships set state = 'removed', updated_at = now() where project_id = $1 and user_id = $2", [projectId, userId]);
}

export interface SeededUser {
  /** DB 내부 번호. */
  id: string;
  /** 화면과 API에서 쓰는 계정 코드. */
  publicId: string;
  displayName: string;
  /** 이 계정으로 로그인한 세션 쿠키의 값. AI 팀원 계정의 세션은 읽기만 된다. */
  sessionToken: string;
  /** AI 팀원 계정의 토큰. 워커 주소(/worker/v1)에 Authorization 헤더로 보낸다. 사람 계정에는 없다. */
  agentToken?: string;
}

/** API가 쓰는 세션 쿠키의 이름. 시험 환경은 http라 __Host- 접두어가 없다. */
export const SESSION_COOKIE = 'mandu_session';

/**
 * 이 시험만 쓰는 계정을 만들고 로그인한 세션까지 넣는다. 로그인 서버를 거치지 않는다.
 * 미리 넣어 둔 계정(alice 등)은 동시에 도는 다른 시험과 함께 쓰므로, 한 사람이 가진 것의 전체 개수를 확인하는 시험은 이 계정을 쓴다.
 * 실제 로그인 없이 넣은 사람 세션의 암호문 자리에는 무작위 값을 넣는다. 재확인 시험은 실제 로그인을 쓴다.
 * 쿠키 값의 지문은 서버와 같은 방법(서버 비밀값의 HMAC-SHA-256)으로 만든다.
 */
export async function addSignedInUser(owner: Pool, label: string, sessionSecret: string): Promise<SeededUser> {
  const displayName = `${label} ${randomUUID().slice(0, 8)}`;
  const { rows } = await owner.query<{ id: string; public_id: string }>(
    'insert into mandu.users (issuer, subject, display_name) values ($1, $2, $3) returning id, public_id',
    ['https://login.test/realms/mandu', randomUUID(), displayName],
  );
  const user = rows[0]!;
  const sessionToken = await addSession(owner, user.id, sessionSecret);
  return { id: user.id, publicId: user.public_id, displayName, sessionToken };
}

/** 이미 있는 계정에 로그인한 세션을 하나 더 넣고 쿠키의 값을 돌려준다. 계정을 정지하면 세션이 지워지므로, 다시 켠 뒤 이어서 쓸 때 부른다. */
export async function addSession(owner: Pool, userId: string, sessionSecret: string): Promise<string> {
  const sessionToken = randomBytes(32).toString('base64url');
  const hash = createHmac('sha256', sessionSecret).update(sessionToken, 'utf8').digest();
  // 로그인 서버가 없는 시험 자료는 한 시간 동안 확인된 상태로 만든다. 실제 계정은 이 경로를 쓰지 않는다.
  await owner.query(
    `insert into mandu.sessions (token_hash, user_id, expires_at, oidc_refresh, oidc_checked_at)
     values ($1, $2, now() + interval '1 hour', $3, now() + interval '1 hour')`,
    [hash, userId, randomBytes(32)],
  );
  return sessionToken;
}

/** 개발 서버가 AI 팀원 계정에 쓰는 발급자. infra/dev-host/agent-session.mjs와 같은 값이다. */
export const AGENT_ISSUER = 'urn:mandu:dev-host:agent';

/**
 * 이 시험만 쓰는 AI 팀원 계정을 만들고 브라우저 세션(읽기만 된다)과 토큰을 넣는다. managerId는 그 계정을 책임지는 사람의 DB 번호다.
 * null을 주면 책임지는 사람이 없는 계정이 되어 모든 요청이 거절된다.
 */
export async function addSignedInAgent(owner: Pool, label: string, sessionSecret: string, managerId: string | null): Promise<SeededUser> {
  const displayName = `${label} ${randomUUID().slice(0, 8)}`;
  const { rows } = await owner.query<{ id: string; public_id: string }>(
    "insert into mandu.users (issuer, subject, display_name, kind, managed_by) values ($1, $2, $3, 'agent', $4) returning id, public_id",
    [AGENT_ISSUER, randomUUID(), displayName, managerId],
  );
  const user = rows[0]!;
  const sessionToken = randomBytes(32).toString('base64url');
  const hash = createHmac('sha256', sessionSecret).update(sessionToken, 'utf8').digest();
  await owner.query("select mandu.create_session($1, $2, interval '1 hour')", [hash, user.id]);
  return { id: user.id, publicId: user.public_id, displayName, sessionToken, agentToken: await addAgentToken(owner, user.id) };
}

/**
 * AI 팀원 계정의 서버 행을 찾거나 만들어 내부 번호를 돌려준다. 운영자 명령을 거치지 않고 행을 직접 넣는다.
 * 같은 이름의 끊지 않은 서버가 있으면 그 서버다. 사람 계정의 번호를 주면 외래 키가 거절한다.
 */
export async function addAgentDevice(owner: Pool, userId: string, name = 'dev-host'): Promise<string> {
  const found = await owner.query<{ id: string }>('select id from mandu.agent_devices where user_id = $1 and disconnected_at is null and lower(name) = lower($2)', [userId, name]);
  if (found.rows[0] !== undefined) return found.rows[0].id;
  const { rows } = await owner.query<{ id: string }>('insert into mandu.agent_devices (user_id, name) values ($1, $2) returning id', [userId, name]);
  return rows[0]!.id;
}

/**
 * AI 팀원 계정에 토큰 한 개를 넣고 원문을 돌려준다. 운영자 명령을 거치지 않고 행을 직접 넣는다(살아 있는 토큰의 수 제한을 받지 않는다).
 * 토큰은 device 이름의 서버에 붙고, 이미 쓰던 토큰으로 넣는다(처음 쓸 때 같은 서버의 다른 토큰을 회수하지 않는다).
 * 지문은 서버와 같은 방법(SHA-256)으로 만든다. 사람 계정의 번호를 주면 외래 키가 거절한다.
 */
export async function addAgentToken(owner: Pool, userId: string, device = 'dev-host'): Promise<string> {
  const token = newAgentToken();
  // 사람 계정이면 서버 행이 아니라 토큰 행의 외래 키가 거절하게, 서버 없이 넣어 본다.
  const kind = await owner.query<{ kind: string }>('select kind from mandu.users where id = $1', [userId]);
  const deviceId = kind.rows[0]?.kind === 'agent' ? await addAgentDevice(owner, userId, device) : null;
  await owner.query(
    "insert into mandu.agent_tokens (token_hash, user_id, device_id, note, expires_at, first_used_at) values ($1, $2, coalesce($3, (select max(id) from mandu.agent_devices)), '시험', now() + interval '30 days', now())",
    [agentTokenHash(token), userId, deviceId],
  );
  return token;
}

/** 워커 주소에 토큰을 실어 보낼 때의 헤더. */
export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

/** 시험 전용 계정 한 세션에만 삭제를 위한 본인 확인을 넣는다. 실제 재로그인은 별도로 시험한다. */
export async function confirmDeletion(owner: Pool, user: SeededUser, project: SeededProject, ageSeconds = 0) {
  const hash = createHmac('sha256', apiServerEnv.MANDU_SESSION_SECRET!).update(user.sessionToken, 'utf8').digest();
  await owner.query(`update mandu.sessions set deletion_project=$2, reauthenticated_at=clock_timestamp()-make_interval(secs=>$3)
    where token_hash=$1`, [hash, project.publicId, ageSeconds]);
}
