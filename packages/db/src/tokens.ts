import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import pg from 'pg';

/* AI 팀원 토큰. AI 팀원은 이 토큰을 Authorization 헤더로 보내 워커 주소(/worker/v1)를 쓴다.
   토큰은 서버(mandu.agent_devices)에 묶인다. 서버를 끊으면 그 서버의 토큰만 끝난다.
   새 서버는 책임지는 사람이 만든 일회용 등록 코드로 붙인다(devices.ts). 그때 토큰은 그 서버가 만들고 지문만 보낸다.
   이 파일의 발급과 회수는 마이그레이션 계정의 운영자 명령이다. 첫 서버를 세울 때와 화면을 쓸 수 없을 때의 수단으로 남긴다.
   원문은 발급할 때 한 번만 나오고 DB에는 지문(SHA-256)만 둔다. */

/** 비밀값 검사 도구가 찾을 수 있게 붙이는 접두. */
export const AGENT_TOKEN_PREFIX = 'mandu_agt_';
// 접두 뒤에 무작위 32바이트(256비트)를 base64url로 적은 43자.
const TOKEN = /^mandu_agt_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function newAgentToken(): string {
  return AGENT_TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

/**
 * 토큰의 지문(SHA-256). 형식이 다르면 조회하지 않도록 null을 돌려준다.
 * 토큰은 256비트 무작위 값이라 소금이나 느린 해시 없이도 지문에서 원문을 찾을 수 없다.
 */
export function agentTokenHash(token: string | undefined): Buffer | null {
  if (token === undefined || !TOKEN.test(token)) return null;
  return createHash('sha256').update(token, 'utf8').digest();
}

export interface AgentAccount {
  id: string;
  publicId: string;
  displayName: string;
  /** 토큰이 묶인 서버의 내부 번호. 이력에 남길 때만 쓴다(withScope의 deviceId). 응답에 싣지 않는다. */
  deviceId: string;
  /** 서버를 가리키는 번호와 사람이 정한 이름. */
  devicePublicId: string;
  deviceName: string;
  /** 이 토큰이 끝나는 때. */
  tokenExpiresAt: Date;
}

/**
 * 토큰의 지문으로 AI 팀원 계정과 토큰이 묶인 서버를 찾는다. 사용자 범위가 생기기 전에 부른다.
 * 틀렸거나, 끝났거나, 14일 동안 쓰지 않았거나, 회수했거나, 서버를 끊었거나, 계정이나 책임지는 사람이 정지됐으면 모두 null이다.
 */
export async function findAgentToken(pool: pg.Pool, tokenHash: Buffer): Promise<AgentAccount | null> {
  const { rows } = await pool.query<{ user_id: string; public_id: string; display_name: string; device_id: string; device_public_id: string; device_name: string; token_expires_at: Date }>(
    'select user_id, public_id, display_name, device_id, device_public_id, device_name, token_expires_at from mandu.find_agent_token($1)',
    [tokenHash],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.user_id,
    publicId: row.public_id,
    displayName: row.display_name,
    deviceId: row.device_id,
    devicePublicId: row.device_public_id,
    deviceName: row.device_name,
    tokenExpiresAt: row.token_expires_at,
  };
}

export async function connected<T>(connection: pg.ClientConfig, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ ...connection, application_name: 'mandu-admin' });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export interface IssuedAgentToken {
  /** 토큰의 원문. 여기서 한 번만 나온다. 화면, 로그, 명령의 인수에 싣지 않는다. */
  token: string;
  /** 목록과 회수에서 이 토큰을 가리키는 번호. */
  tokenId: string;
  accountId: string;
  displayName: string;
  expiresAt: Date;
  /** 토큰을 붙인 서버의 번호와 이름. */
  deviceId: string;
  deviceName: string;
}

/** 운영자 명령이 서버 이름을 주지 않았을 때 쓰는 이름. 021이 이전의 토큰을 옮긴 서버의 이름과 같다. */
export const DEFAULT_DEVICE_NAME = 'dev-host';

/**
 * AI 팀원 계정에 토큰을 발급한다. 마이그레이션 계정으로만 된다(앱 계정에는 권한이 없다).
 * account는 계정 코드이거나 개발 서버에서 만든 이름이다. device는 토큰을 붙일 서버의 이름이고, 그 이름의 끊지 않은 서버가 없으면 만든다.
 * 사람 계정, 정지된 계정, 살아 있는 토큰이 이미 둘인 서버는 거절한다.
 */
export function issueAgentToken(connection: pg.ClientConfig, account: string, note = '', device: string = DEFAULT_DEVICE_NAME): Promise<IssuedAgentToken> {
  return connected(connection, async (client) => {
    const token = newAgentToken();
    const { rows } = await client.query<{ token_id: string; account_id: string; display_name: string; expires_at: Date; device_id: string; device_name: string }>(
      'select token_id, account_id, display_name, expires_at, device_id, device_name from mandu_private.issue_agent_token($1, $2, $3, $4)',
      [account, agentTokenHash(token), note, device],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('issue_agent_token returned no row');
    return { token, tokenId: row.token_id, accountId: row.account_id, displayName: row.display_name, expiresAt: row.expires_at, deviceId: row.device_id, deviceName: row.device_name };
  });
}

export interface AgentTokenRow {
  tokenId: string;
  accountId: string;
  displayName: string;
  /** 토큰이 묶인 서버의 번호와 이름. */
  deviceId: string;
  deviceName: string;
  note: string;
  issuedBy: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date;
  /** live: 쓸 수 있음. expired: 30일이 지남. unused: 14일 동안 쓰지 않음. revoked: 회수함. */
  state: 'live' | 'expired' | 'unused' | 'revoked';
}

/** 발급한 토큰의 목록. 값과 지문은 싣지 않는다. account를 주면 그 계정의 것만. */
export function listAgentTokens(connection: pg.ClientConfig, account?: string): Promise<AgentTokenRow[]> {
  return connected(connection, async (client) => {
    const { rows } = await client.query<{
      token_id: string;
      account_id: string;
      display_name: string;
      device_id: string;
      device_name: string;
      note: string;
      issued_by: string;
      created_at: Date;
      expires_at: Date;
      last_used_at: Date;
      state: AgentTokenRow['state'];
    }>(
      `select t.public_id as token_id, u.public_id as account_id, u.display_name, d.public_id as device_id, d.name as device_name,
              t.note, t.issued_by, t.created_at, t.expires_at, t.last_used_at,
              case when t.revoked_at is not null then 'revoked'
                   when t.expires_at <= now() then 'expired'
                   when t.last_used_at <= now() - interval '14 days' then 'unused'
                   else 'live' end as state
       from mandu.agent_tokens t
       join mandu.users u on u.id = t.user_id
       join mandu.agent_devices d on d.id = t.device_id
       where $1::text is null or t.user_id = (mandu_private.agent_account($1)).id
       order by t.created_at desc, t.id desc`,
      [account ?? null],
    );
    return rows.map((row) => ({
      tokenId: row.token_id,
      accountId: row.account_id,
      displayName: row.display_name,
      deviceId: row.device_id,
      deviceName: row.device_name,
      note: row.note,
      issuedBy: row.issued_by,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      state: row.state,
    }));
  });
}

/** 토큰을 회수한다. tokenId를 주면 그 하나만, 생략하면 그 계정의 토큰을 모두 끝낸다. 회수한 수를 돌려준다. */
export function revokeAgentTokens(connection: pg.ClientConfig, account: string, tokenId?: string): Promise<number> {
  if (tokenId !== undefined && !UUID.test(tokenId)) return Promise.reject(new Error('Token number must be a UUID'));
  return connected(connection, async (client) => {
    const { rows } = await client.query<{ revoked: number }>('select mandu_private.revoke_agent_tokens($1, $2) as revoked', [account, tokenId ?? null]);
    return rows[0]?.revoked ?? 0;
  });
}

/**
 * 방금 발급한 토큰 하나만 남기고 같은 서버의 다른 토큰을 모두 끝낸다. 토큰을 교체할 때 쓴다. 회수한 수를 돌려준다.
 * 같은 계정의 다른 서버에 붙은 토큰은 건드리지 않는다. 한 서버의 교체가 다른 서버를 끊지 않는다.
 */
export function revokeOtherAgentTokens(connection: pg.ClientConfig, accountId: string, keepTokenId: string): Promise<number> {
  if (!UUID.test(keepTokenId)) return Promise.reject(new Error('Token number must be a UUID'));
  return connected(connection, async (client) => {
    const { rowCount } = await client.query(
      `update mandu.agent_tokens t set revoked_at = now()
       from mandu.users u, mandu.agent_tokens kept
       where u.id = t.user_id and u.public_id = $1 and u.kind = 'agent' and t.revoked_at is null
         and kept.public_id = $2 and kept.user_id = u.id and t.device_id = kept.device_id and t.id <> kept.id`,
      [accountId, keepTokenId],
    );
    return rowCount ?? 0;
  });
}

/**
 * 토큰을 본인만 읽는 파일(0600)에 쓴다. 폴더가 없으면 본인만 들어가는 폴더(0700)로 만든다.
 * 임시 파일에 다 쓴 뒤 이름을 바꿔, 쓰다 만 파일이나 넓은 권한의 파일이 잠깐이라도 보이지 않게 한다.
 */
export async function writeAgentTokenFile(path: string, token: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    // wx: 이미 있는 파일이나 남이 걸어 둔 링크를 따라가 쓰지 않는다.
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(`${token}\n`, 'utf8');
    } finally {
      await file.close();
    }
    // umask와 상관없이 본인만 읽게 한다.
    await chmod(temp, 0o600);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
