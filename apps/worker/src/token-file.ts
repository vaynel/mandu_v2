import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

/* 이 서버의 AI 팀원 토큰을 만들고 파일에 쓴다.
   토큰은 이 서버에서 만들어 지문(SHA-256)만 Mandu에 보낸다. 원문은 등록할 때 통신에 실리지 않는다.
   packages/db/src/tokens.ts의 newAgentToken, writeAgentTokenFile과 같은 형식과 같은 동작이다.
   묶은 명령이 DB 패키지를 끌고 오지 않게 여기에 따로 둔다. */

/** 접두 뒤에 무작위 32바이트(256비트)를 base64url로 적은 43자. */
export function newToken(): string {
  return `mandu_agt_${randomBytes(32).toString('base64url')}`;
}

/** 토큰의 SHA-256 지문을 base64url로 적은 43자. 등록할 때 원문 대신 보낸다. */
export function tokenHashText(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('base64url');
}

export interface StagedTokenFile {
  /** 임시 파일을 토큰 파일로 바꾼다. to를 주면 같은 폴더의 그 이름으로 둔다. 같은 폴더 안의 이름 바꾸기라 쓰다 만 파일이 보이지 않는다. */
  commit(to?: string): Promise<void>;
  /** 임시 파일을 지운다. 붙지 못한 토큰을 남기지 않는다. */
  discard(): Promise<void>;
}

/**
 * 토큰을 본인만 읽는 임시 파일(0600)에 써 둔다. 폴더가 없으면 본인만 들어가는 폴더(0700)로 만든다.
 * 서버가 등록을 받아 준 뒤에 commit으로 자리에 놓는다. 그 전에 멈추면 토큰 파일은 전과 같다.
 */
export async function stageTokenFile(path: string, token: string): Promise<StagedTokenFile> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const discard = () => rm(temp, { force: true }).catch(() => undefined);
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
  } catch (error) {
    await discard();
    throw error;
  }
  return {
    commit: async (to = path) => {
      try {
        await rename(temp, to);
      } catch (error) {
        await discard();
        throw error;
      }
    },
    discard: async () => {
      await discard();
    },
  };
}
