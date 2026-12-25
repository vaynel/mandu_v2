import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { connected } from './tokens.js';

/* AI 팀원이 붙은 서버와 일회용 등록 코드.
   - 책임지는 사람이 코드를 만들고(화면이 생기기 전에는 운영자 명령), 새 서버의 `mandu enroll`이 그 코드로 서버 행과 토큰을 얻는다.
   - 코드는 256비트 무작위 값이고 10분 뒤 끝나며 한 번만 쓸 수 있다. 원문은 만들 때 한 번만 나오고 DB에는 지문(SHA-256)만 둔다.
   - 토큰은 새 서버가 만들어 지문만 보낸다. 등록할 때 토큰의 원문은 통신에도 DB에도 없다. */

/** 비밀값 검사 도구가 찾을 수 있게 붙이는 접두. */
export const ENROLLMENT_CODE_PREFIX = 'mandu_enr_';
// 접두 뒤에 무작위 32바이트(256비트)를 base64url로 적은 43자.
const CODE = /^mandu_enr_[A-Za-z0-9_-]{43}$/;
// SHA-256 지문(32바이트)을 base64url로 적은 43자. 마지막 글자는 남는 비트가 0인 것만 받아, 한 지문을 적는 방법이 하나뿐이게 한다.
const HASH_TEXT = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function newEnrollmentCode(): string {
  return ENROLLMENT_CODE_PREFIX + randomBytes(32).toString('base64url');
}

/** 등록 코드의 지문(SHA-256). 형식이 다르면 조회하지 않도록 null을 돌려준다. */
export function enrollmentCodeHash(code: string | undefined): Buffer | null {
  if (code === undefined || !CODE.test(code)) return null;
  return createHash('sha256').update(code, 'utf8').digest();
}

/** 새 서버가 보낸 토큰 지문(base64url 43자)을 바이트로 바꾼다. 형식이 다르면 null. */
export function parseTokenHash(text: string | undefined): Buffer | null {
  if (text === undefined || !HASH_TEXT.test(text)) return null;
  return Buffer.from(text, 'base64url');
}

export interface EnrolledDevice {
  /** 서버를 가리키는 번호와 책임지는 사람이 정한 이름. */
  deviceId: string;
  deviceName: string;
  accountId: string;
  displayName: string;
  /** 그 AI 팀원을 책임지는 사람의 이름. */
  managerName: string;
  /** 새 토큰이 끝나는 때. */
  expiresAt: Date;
}

/**
 * 등록 코드를 써서 서버와 토큰을 만든다. 사용자 범위가 생기기 전에 부른다.
 * 코드가 틀렸거나, 끝났거나, 이미 다른 토큰에 쓰였거나, 취소됐거나, 계정이나 책임지는 사람이 정지됐거나 바뀌었으면 모두 null이다.
 * 같은 코드와 같은 토큰 지문이 다시 오면 같은 결과를 돌려주고 아무것도 더 만들지 않는다.
 */
export async function redeemAgentEnrollment(pool: pg.Pool, codeHash: Buffer, tokenHash: Buffer, host: string, clientVersion: string): Promise<EnrolledDevice | null> {
  const { rows } = await pool.query<{ device_id: string; device_name: string; account_id: string; display_name: string; manager_name: string; expires_at: Date }>(
    'select device_id, device_name, account_id, display_name, manager_name, expires_at from mandu.redeem_agent_enrollment($1, $2, $3, $4)',
    [codeHash, tokenHash, host, clientVersion],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return { deviceId: row.device_id, deviceName: row.device_name, accountId: row.account_id, displayName: row.display_name, managerName: row.manager_name, expiresAt: row.expires_at };
}

export interface AgentDeviceRow {
  deviceId: string;
  accountId: string;
  displayName: string;
  name: string;
  /** 서버가 스스로 알려 준 호스트 이름과 명령의 버전. 믿는 값이 아니다. */
  reportedHost: string;
  clientVersion: string;
  createdAt: Date;
  lastSeenAt: Date;
  /** live: 쓸 수 있는 토큰이 있음. expired: 끊지는 않았지만 토큰이 끝남. disconnected: 끊음. */
  state: 'live' | 'expired' | 'disconnected';
}

/** 서버의 목록(운영자 명령). account를 주면 그 계정의 것만. 토큰과 지문은 싣지 않는다. */
export function listAgentDevices(connection: pg.ClientConfig, account?: string): Promise<AgentDeviceRow[]> {
  return connected(connection, async (client) => {
    const { rows } = await client.query<{
      device_id: string;
      account_id: string;
      display_name: string;
      name: string;
      reported_host: string;
      client_version: string;
      created_at: Date;
      last_seen_at: Date;
      state: AgentDeviceRow['state'];
    }>(
      `select d.public_id as device_id, u.public_id as account_id, u.display_name, d.name, d.reported_host, d.client_version, d.created_at, d.last_seen_at,
              case when d.disconnected_at is not null then 'disconnected'
                   when exists (select 1 from mandu.agent_tokens t
                                where t.device_id = d.id and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days') then 'live'
                   else 'expired' end as state
       from mandu.agent_devices d
       join mandu.users u on u.id = d.user_id
       where $1::text is null or d.user_id = (mandu_private.agent_account($1)).id
       order by d.created_at desc, d.id desc`,
      [account ?? null],
    );
    return rows.map((row) => ({
      deviceId: row.device_id,
      accountId: row.account_id,
      displayName: row.display_name,
      name: row.name,
      reportedHost: row.reported_host,
      clientVersion: row.client_version,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      state: row.state,
    }));
  });
}

/** 서버 하나를 끊는다(운영자 명령). device는 서버 번호나 끊지 않은 서버의 이름이다. 끊은 수(0이나 1)를 돌려준다. */
export function disconnectAgentDevice(connection: pg.ClientConfig, account: string, device: string): Promise<number> {
  return connected(connection, async (client) => {
    const { rows } = await client.query<{ disconnected: number }>('select mandu_private.disconnect_agent_device($1, $2) as disconnected', [account, device]);
    return rows[0]?.disconnected ?? 0;
  });
}

export interface IssuedEnrollmentCode {
  /** 코드의 원문. 여기서 한 번만 나온다. 로그, 명령의 인수, 환경 변수에 싣지 않는다. */
  code: string;
  enrollmentId: string;
  accountId: string;
  displayName: string;
  deviceName: string;
  expiresAt: Date;
}

/**
 * 등록 코드를 만든다(운영자 명령, 화면이 생기기 전의 수단). 코드는 그 AI를 지금 책임지는 사람의 것으로 적힌다.
 * target.name은 새 서버의 이름, target.device는 다시 붙일 서버의 번호나 이름이다. 둘 가운데 하나만 준다.
 */
export function createEnrollmentCode(connection: pg.ClientConfig, account: string, target: { name: string } | { device: string }): Promise<IssuedEnrollmentCode> {
  return connected(connection, async (client) => {
    const code = newEnrollmentCode();
    const { rows } = await client.query<{ enrollment_id: string; account_id: string; display_name: string; device_name: string; expires_at: Date }>(
      'select enrollment_id, account_id, display_name, device_name, expires_at from mandu_private.create_agent_enrollment($1, $2, $3, $4)',
      [account, 'device' in target ? target.device : null, 'name' in target ? target.name : null, enrollmentCodeHash(code)],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('create_agent_enrollment returned no row');
    return { code, enrollmentId: row.enrollment_id, accountId: row.account_id, displayName: row.display_name, deviceName: row.device_name, expiresAt: row.expires_at };
  });
}

/** 쓰지 않은 코드를 취소한다(운영자 명령). 파일에 쓰지 못한 코드를 남기지 않을 때 쓴다. */
export function cancelEnrollmentCode(connection: pg.ClientConfig, enrollmentId: string): Promise<void> {
  return connected(connection, async (client) => {
    await client.query('update mandu.agent_enrollments set canceled_at = now() where public_id = $1 and used_at is null and canceled_at is null', [enrollmentId]);
  });
}
