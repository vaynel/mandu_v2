import { isAbsolute } from 'node:path';
import type pg from 'pg';
import { issueAgentToken, listAgentTokens, revokeAgentTokens, revokeOtherAgentTokens, writeAgentTokenFile } from './tokens.js';

/* 운영자 명령 "agent token". 마이그레이션 계정으로만 실행된다.
   토큰의 원문은 명령의 인수로 받지 않는다(프로세스 목록에 보인다). 이 명령이 만들어 파일에 쓰거나 한 번만 출력한다. */

export const TOKEN_USAGE = [
  '사용법: agent token issue <AI 계정 코드나 이름> [--out <파일의 절대 경로>] [--note <메모>] [--device <서버 이름>] [--replace]',
  '        agent token list [<AI 계정 코드나 이름>]',
  '        agent token revoke <AI 계정 코드나 이름> [<토큰 번호>]',
].join('\n');

export class UsageError extends Error {}

interface IssueArgs {
  account: string;
  out?: string;
  note?: string;
  /** 토큰을 붙일 서버의 이름. 주지 않으면 dev-host다. 그 이름의 끊지 않은 서버가 없으면 만든다. */
  device?: string;
  /** 새 토큰을 파일에 쓴 뒤 같은 서버의 다른 토큰을 모두 회수한다. 파일이 하나뿐인 곳에서 토큰을 교체할 때 쓴다. 다른 서버의 토큰은 그대로다. */
  replace: boolean;
}

/** issue의 인수를 읽는다. 모르는 옵션이나 값이 빠진 옵션이 있으면 아무것도 하지 않게 오류를 낸다. */
export function parseIssueArgs(args: readonly string[]): IssueArgs {
  const [account, ...rest] = args;
  if (account === undefined || account.startsWith('--')) throw new UsageError('Account is missing');
  const parsed: IssueArgs = { account, replace: false };
  for (let index = 0; index < rest.length; ) {
    const key = rest[index];
    if (key === '--replace') {
      parsed.replace = true;
      index += 1;
      continue;
    }
    const value = rest[index + 1];
    if (value === undefined || (key !== '--out' && key !== '--note' && key !== '--device')) throw new UsageError(`Unknown or incomplete option: ${key}`);
    if (key === '--out') {
      if (!isAbsolute(value)) throw new UsageError('--out must be an absolute path');
      parsed.out = value;
    } else if (key === '--device') {
      parsed.device = value;
    } else {
      parsed.note = value;
    }
    index += 2;
  }
  // 다른 토큰을 끝내는 것은 새 토큰이 파일에 안전하게 쓰인 뒤여야 한다. 화면에만 내보내는 발급과는 함께 쓰지 않는다.
  if (parsed.replace && parsed.out === undefined) throw new UsageError('--replace needs --out');
  return parsed;
}

const STATES = { live: '사용 중', expired: '만료', unused: '14일 미사용으로 끝남', revoked: '회수함' } as const;

/**
 * 명령을 실행하고 출력할 줄을 print로 넘긴다.
 * 토큰의 원문은 --out을 주지 않은 issue에서만, 마지막 줄로 한 번 출력한다. --out을 주면 파일(0600)에만 쓰고 출력하지 않는다.
 */
export async function runTokenCommand(connection: pg.ClientConfig, args: readonly string[], print: (line: string) => void): Promise<void> {
  const [action, ...rest] = args;
  if (action === 'issue') {
    const { account, out, note, device, replace } = parseIssueArgs(rest);
    const issued = await issueAgentToken(connection, account, note ?? '', device);
    print(`계정: ${issued.displayName} (${issued.accountId})`);
    print(`서버: ${issued.deviceName} (${issued.deviceId})`);
    print(`토큰 번호: ${issued.tokenId}`);
    print(`만료: ${issued.expiresAt.toISOString()} (14일 동안 쓰지 않으면 그 전에 끝남)`);
    if (out === undefined) {
      print('아래 토큰은 지금 한 번만 보입니다. 본인만 읽는 파일(0600)에 옮기고 화면 기록에 남기지 마세요.');
      print(issued.token);
      return;
    }
    try {
      await writeAgentTokenFile(out, issued.token);
    } catch (error) {
      // 파일에 쓰지 못한 토큰은 누구도 가질 수 없으므로 바로 회수한다.
      await revokeAgentTokens(connection, issued.accountId, issued.tokenId);
      throw error;
    }
    print(`토큰 파일: ${out}`);
    if (replace) print(`회수한 이전 토큰: ${await revokeOtherAgentTokens(connection, issued.accountId, issued.tokenId)}개`);
    else {
      const others = (await listAgentTokens(connection, issued.accountId)).filter((token) => token.state === 'live' && token.tokenId !== issued.tokenId && token.deviceId === issued.deviceId);
      for (const other of others) print(`이 서버에 아직 살아 있는 다른 토큰: ${other.tokenId}. 쓰지 않으면 revoke로 회수하세요.`);
    }
    return;
  }
  if (action === 'list') {
    if (rest.length > 1) throw new UsageError('Too many arguments');
    const tokens = await listAgentTokens(connection, rest[0]);
    if (tokens.length === 0) print('발급한 토큰이 없습니다.');
    for (const token of tokens) {
      print(
        `${token.tokenId}  ${token.displayName} (${token.accountId})  서버 ${token.deviceName}  ${STATES[token.state]}  만료 ${token.expiresAt.toISOString()}  마지막 사용 ${token.lastUsedAt.toISOString()}  발급 ${token.issuedBy}${token.note === '' ? '' : `  메모: ${token.note}`}`,
      );
    }
    return;
  }
  if (action === 'revoke') {
    const [account, tokenId, extra] = rest;
    if (account === undefined || extra !== undefined) throw new UsageError('Account is missing or too many arguments');
    const revoked = await revokeAgentTokens(connection, account, tokenId);
    print(`회수한 토큰: ${revoked}개`);
    return;
  }
  throw new UsageError('Unknown action');
}
