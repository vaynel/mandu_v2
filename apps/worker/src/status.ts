import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import * as z from 'zod/v4';
import { createClient, type ManduClient } from './client.js';
import { type Config, ConfigError, defaultTokenFile, parseOrigin } from './config.js';
import { plain, scriptPath, shellQuote } from './enroll.js';
import { hooksInstallCommand, hooksState, missingPrograms } from './hooks.js';
import { BUNDLED, CLIENT_VERSION } from './version.js';

/* `mandu status`: 이 서버가 어느 AI 팀원 계정에 어떤 이름으로 붙어 있는지와 토큰이 언제 끝나는지를 보여 준다.
   개발 서버의 `dev-host.sh agent-token check`를 저장소 없는 서버에서 대신한다. 토큰의 값은 보이지 않는다.
   묶은 단일 파일로 돌 때는 Mandu가 내려 주는 파일의 SHA-256과 제 파일을 견줘 다르면 다시 받으라고 알린다. 스스로 바꾸지는 않는다. */

export const STATUS_USAGE = [
  '사용법: mandu status [--url <Mandu 주소(https)>] [--token-file <토큰 파일의 절대 경로>]',
  '  주지 않은 값은 환경 변수 MANDU_URL과 MANDU_TOKEN_FILE에서 읽습니다. 토큰 파일의 기본은 ~/.config/mandu/<Mandu 호스트>/agent.token 입니다.',
].join('\n');

export function parseStatusArgs(args: readonly string[], env: Record<string, string | undefined>, home?: string): Config {
  let url: string | undefined;
  let tokenFile: string | undefined;
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (key === '--url' && value !== undefined && url === undefined) url = value;
    else if (key === '--token-file' && value !== undefined && tokenFile === undefined) tokenFile = value;
    else throw new ConfigError('받지 않는 인수가 있습니다.');
  }
  const origin = url === undefined ? parseOrigin(env.MANDU_URL) : parseOrigin(url, '--url');
  const file = tokenFile ?? (env.MANDU_TOKEN_FILE === undefined || env.MANDU_TOKEN_FILE === '' ? defaultTokenFile(origin, home) : env.MANDU_TOKEN_FILE);
  if (!isAbsolute(file)) throw new ConfigError('토큰 파일은 절대 경로여야 합니다.');
  return { origin, tokenFile: file };
}

const me = z.object({
  account: z.object({ id: z.string(), displayName: z.string(), managedBy: z.object({ displayName: z.string() }).nullable() }),
  device: z.object({ id: z.string(), name: z.string() }),
});
const device = z.object({ device: z.object({ id: z.string(), name: z.string(), tokenExpiresAt: z.string() }) });

/** 계정, 책임지는 사람, 서버 이름, 토큰의 만료를 줄로 만든다. now는 남은 날을 세는 기준이다. */
export async function statusLines(config: Config, client: ManduClient, now: Date = new Date()): Promise<string[]> {
  const account = me.parse(await client.get('/worker/v1/me'));
  const current = device.parse(await client.get('/worker/v1/device')).device;
  const expires = new Date(current.tokenExpiresAt);
  const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000);
  return [
    `Mandu 주소: ${config.origin}`,
    `AI 팀원: ${plain(account.account.displayName)} (${plain(account.account.id)})`,
    `책임지는 사람: ${account.account.managedBy === null ? '없음' : plain(account.account.managedBy.displayName)}`,
    `서버 이름: ${plain(current.name)} (${plain(current.id)})`,
    `토큰 만료: ${Number.isNaN(expires.getTime()) ? '알 수 없음' : `${expires.toISOString()} (${days}일 남음, 14일 동안 쓰지 않으면 그 전에 끝남)`}`,
    `토큰 파일: ${config.tokenFile}`,
    `명령 버전: ${CLIENT_VERSION}`,
  ];
}

/**
 * Mandu가 내려 주는 mandu.mjs의 SHA-256과 이 파일의 SHA-256을 견준다. 토큰을 싣지 않는 요청이다.
 * 같으면 'same', 다르면 'different', 서버가 파일을 내려 주지 않거나 닿지 못했으면 'unknown'.
 */
export async function compareWithServer(origin: string, file: string, send: typeof fetch = fetch): Promise<'same' | 'different' | 'unknown'> {
  try {
    const response = await send(new URL('/cli/mandu.mjs.sha256', origin), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return 'unknown';
    const published = /^[0-9a-f]{64}/.exec((await response.text()).slice(0, 200).trim())?.[0];
    if (published === undefined) return 'unknown';
    return createHash('sha256').update(await readFile(file)).digest('hex') === published ? 'same' : 'different';
  } catch {
    return 'unknown';
  }
}

export async function runStatus(args: readonly string[], env: Record<string, string | undefined>, print: (line: string) => void = (line) => void process.stdout.write(`${line}\n`)): Promise<void> {
  const config = parseStatusArgs(args, env);
  for (const line of await statusLines(config, createClient(config))) print(line);
  const script = scriptPath();
  const hooks = await hooksState(config);
  if (hooks === 'installed') print('작업 과정 기록(훅): 설치됨');
  else if (hooks === 'unreadable') print('작업 과정 기록(훅): 확인하지 못했습니다. Claude Code의 설정 파일을 읽을 수 없거나 JSON이 깨져 있습니다.');
  else print(`작업 과정 기록(훅): ${hooks === 'none' ? '설치되지 않음' : '일부만 있거나 다른 주소를 가리킴'}. 설치: ${hooksInstallCommand(config, process.execPath, script)}`);
  if (hooks !== 'unreadable') {
    const missing = await missingPrograms();
    if (missing.length > 0) print(`작업 과정 기록(훅): 훅이 부르는 파일이 없어 기록되지 않습니다(${missing.map(plain).join(', ')}). 다시 설치: ${hooksInstallCommand(config, process.execPath, script)}`);
  }
  if (!BUNDLED) return;
  const compared = await compareWithServer(config.origin, script);
  if (compared === 'same') print('명령 파일: Mandu 서버의 것과 같습니다.');
  else if (compared === 'different') print(`명령 파일: Mandu 서버의 것과 다릅니다. 다시 받으세요: curl -fsS ${shellQuote(`${config.origin}/cli/mandu.mjs`)} -o ${shellQuote(script)}`);
  else print('명령 파일: Mandu 서버의 것과 같은지 확인하지 못했습니다.');
}
