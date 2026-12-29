import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import * as z from 'zod/v4';
import { AI_TOOL, AI_TOOLS, type AiTool, isAiTool, toolOption } from './ai-tools.js';
import { createClient, type ManduClient } from './client.js';
import { type Config, ConfigError, defaultTokenFile, parseOrigin } from './config.js';
import { plain, scriptPath, shellQuote } from './enroll.js';
import { hooksInstallCommand, hooksState, hookTokenFiles, missingPrograms, settingsPath } from './hooks.js';
import { mcpInstallCommand, mcpState, missingFiles, type RunTool } from './mcp-install.js';
import { BUNDLED, CLIENT_VERSION } from './version.js';

/* `mandu status`: 이 서버가 어느 AI 팀원 계정에 어떤 이름으로 붙어 있는지와 토큰이 언제 끝나는지를 보여 준다.
   개발 서버의 `dev-host.sh agent-token check`를 저장소 없는 서버에서 대신한다. 토큰의 값은 보이지 않는다.
   묶은 단일 파일로 돌 때는 Mandu가 내려 주는 파일의 SHA-256과 제 파일을 견줘 다르면 다시 받으라고 알린다. 스스로 바꾸지는 않는다. */

export const STATUS_USAGE = [
  '사용법: mandu status [--tool claude|codex|antigravity] [--url <Mandu 주소(https)>] [--token-file <토큰 파일의 절대 경로>]',
  '  주지 않은 값은 환경 변수 MANDU_URL과 MANDU_TOKEN_FILE에서 읽습니다. 토큰 파일의 기본은 ~/.config/mandu/<Mandu 호스트>/agent.token(Codex는 codex.token, Antigravity는 antigravity.token)입니다.',
  '  붙은 계정과, AI 도구마다 업무 도구의 등록과 작업 과정 기록의 설치 여부를 보입니다.',
].join('\n');

/** 인수에서 --tool을 꺼낸다. 나머지는 순서대로 돌려준다. */
export function takeTool(args: readonly string[]): { tool?: AiTool; rest: string[] } {
  const at = args.indexOf('--tool');
  if (at === -1) return { rest: [...args] };
  const tool = args[at + 1];
  if (!isAiTool(tool)) throw new ConfigError('--tool 인수는 claude, codex, antigravity 가운데 하나여야 합니다.');
  return { tool, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}

/**
 * 고른 토큰 파일을 다른 AI 도구가 이미 쓰고 있는지. 도구마다 다른 AI 팀원을 쓰기로 했으므로 알린다.
 * 환경 변수에서 온 경로면 다른 도구의 것이 흘러든 것으로 보고 멈춘다. 사용자가 --token-file로 고른 것이면 알리기만 한다.
 */
export async function sharedTokenFile(tool: AiTool, config: Config, options: readonly string[], env: Record<string, string | undefined>, run?: RunTool): Promise<string | null> {
  const file = resolve(config.tokenFile);
  for (const other of AI_TOOLS.filter((item) => item !== tool)) {
    const registered = await mcpState(other, env, undefined, run).then((state) => state.registration?.target?.tokenFile, () => undefined);
    const used = [defaultTokenFile(config.origin, homedir(), other), ...(registered === undefined ? [] : [registered]), ...(await hookTokenFiles(settingsPath(env, undefined, other), other))];
    if (!used.some((item) => resolve(item) === file)) continue;
    const { label } = AI_TOOL[other];
    if (!options.includes('--token-file')) throw new ConfigError(`환경 변수 MANDU_TOKEN_FILE이 ${label}의 토큰 파일을 가리킵니다. 바꾸지 않았습니다. ${AI_TOOL[tool].label}의 AI 팀원 토큰 파일을 --token-file로 주세요.`);
    return `주의: 이 토큰 파일은 ${label}도 씁니다. 두 도구가 같은 AI 팀원으로 일하게 되어 누가 한 일인지 구분되지 않습니다.`;
  }
  return null;
}

export function parseStatusArgs(args: readonly string[], env: Record<string, string | undefined>, home?: string, tool: AiTool = 'claude'): Config {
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
  const file = tokenFile ?? (env.MANDU_TOKEN_FILE === undefined || env.MANDU_TOKEN_FILE === '' ? defaultTokenFile(origin, home, tool) : env.MANDU_TOKEN_FILE);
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

/** 도구 하나의 MCP 등록과 훅 설치를 한 줄씩. 쓰지 않는 도구(둘 다 없음)는 한 줄로 줄인다. */
export async function toolLines(tool: AiTool, config: Config, env: Record<string, string | undefined>, script: string): Promise<string[]> {
  const { label } = AI_TOOL[tool];
  const mcp = await mcpState(tool, env).catch(() => 'unreadable' as const);
  const registration = mcp === 'unreadable' ? null : mcp.registration;
  const hooks = await hooksState(config, settingsPath(env, undefined, tool), tool);
  const install = { mcp: mcpInstallCommand(config, process.execPath, script, tool), hooks: hooksInstallCommand(config, process.execPath, script, tool) };
  if (mcp !== 'unreadable' && registration === null && hooks === 'none') {
    // 도구마다 다른 AI 팀원을 쓴다. 토큰 파일이 없으면 등록 코드로 붙이는 것부터다.
    if (!existsSync(config.tokenFile)) return [`${label}: 쓰지 않음. 쓰려면 그 도구의 AI 팀원을 먼저 붙입니다: ${shellQuote(process.execPath)} ${shellQuote(script)} enroll${toolOption(tool)} --url ${shellQuote(config.origin)}`];
    return [`${label} 업무 도구(MCP): 등록되지 않음. 등록: ${install.mcp}`, `${label} 작업 과정 기록(훅): 설치되지 않음. 설치: ${install.hooks}`];
  }
  const lines: string[] = [];
  if (mcp === 'unreadable') lines.push(`${label} 업무 도구(MCP): 확인하지 못했습니다. 설정 파일을 읽을 수 없거나 JSON이 깨졌거나 주석이 들어 있습니다.`);
  else if (registration === null) lines.push(`${label} 업무 도구(MCP): 등록되지 않음. 등록: ${install.mcp}`);
  else if (registration.target?.origin !== config.origin || registration.target.tokenFile !== config.tokenFile) lines.push(`${label} 업무 도구(MCP): 다른 주소나 토큰 파일로 등록됨${registration.target === null ? '' : `(${plain(registration.target.origin)}, ${plain(registration.target.tokenFile)})`}`);
  else lines.push(`${label} 업무 도구(MCP): 등록됨${registration.local ? '(한 폴더에서만)' : ''}`);
  if (registration !== null) {
    if (!registration.enabled) lines.push(`${label} 업무 도구(MCP): 등록이 꺼져 있어 도구가 보이지 않습니다. 켜기: ${install.mcp}`);
    const gone = await missingFiles(registration);
    if (gone.length > 0) lines.push(`${label} 업무 도구(MCP): 등록이 가리키는 파일이 없어 시작하지 못합니다(${gone.map(plain).join(', ')}). 다시 등록: ${install.mcp}`);
  }
  if (hooks === 'installed') lines.push(`${label} 작업 과정 기록(훅): 설치됨${tool === 'codex' ? '. Codex에서 신뢰해야 켜집니다(codex의 /hooks에서 확인)' : ''}`);
  else if (hooks === 'unreadable') lines.push(`${label} 작업 과정 기록(훅): 확인하지 못했습니다. 설정 파일을 읽을 수 없거나 JSON이 깨졌거나 주석이 들어 있습니다.`);
  else lines.push(`${label} 작업 과정 기록(훅): ${hooks === 'none' ? '설치되지 않음' : '일부만 있거나, 꺼져 있거나, 다른 주소나 토큰 파일을 가리킴'}. 설치: ${install.hooks}`);
  if (hooks !== 'unreadable') {
    const missing = await missingPrograms(settingsPath(env, undefined, tool), tool);
    if (missing.length > 0) lines.push(`${label} 작업 과정 기록(훅): 훅이 부르는 파일이 없어 기록되지 않습니다(${missing.map(plain).join(', ')}). 다시 설치: ${install.hooks}`);
  }
  return lines;
}

/** 다른 도구가 쓰는 토큰 파일. 등록에 적힌 것이 먼저이고, 없으면 기본 자리다. */
async function configOf(tool: AiTool, origin: string, env: Record<string, string | undefined>): Promise<Config> {
  const target = await mcpState(tool, env).then((state) => state.registration?.target, () => undefined);
  return { origin, tokenFile: target?.origin === origin && isAbsolute(target.tokenFile) ? target.tokenFile : defaultTokenFile(origin, homedir(), tool) };
}

export async function runStatus(args: readonly string[], env: Record<string, string | undefined>, print: (line: string) => void = (line) => void process.stdout.write(`${line}\n`)): Promise<void> {
  const { tool: chosen, rest } = takeTool(args);
  const given = parseStatusArgs(rest, env, undefined, chosen);
  // 토큰 파일도 도구도 고르지 않았는데 Claude Code의 것이 없으면, 이 서버에 붙은 다른 도구의 것을 본다.
  if (chosen !== undefined) {
    const shared = await sharedTokenFile(chosen, given, rest, env);
    if (shared !== null) print(shared);
  }
  const picked = chosen === undefined && given.tokenFile === defaultTokenFile(given.origin) && !existsSync(given.tokenFile);
  const tool = chosen ?? (picked ? AI_TOOLS.find((item) => existsSync(defaultTokenFile(given.origin, homedir(), item))) : undefined) ?? 'claude';
  const config = picked ? { origin: given.origin, tokenFile: defaultTokenFile(given.origin, homedir(), tool) } : given;
  for (const line of await statusLines(config, createClient(config))) print(line);
  const script = scriptPath();
  for (const item of AI_TOOLS) {
    print('');
    const used = item === tool ? config : await configOf(item, config.origin, env);
    if (used.tokenFile !== config.tokenFile && existsSync(used.tokenFile)) {
      const name = await createClient(used).get('/worker/v1/me').then((body) => plain(me.parse(body).account.displayName), () => null);
      print(`${AI_TOOL[item].label}의 AI 팀원: ${name ?? '확인하지 못했습니다. 토큰이 끝났거나 서버가 끊겼을 수 있습니다'} (토큰 파일: ${plain(used.tokenFile)})`);
    } else if (item !== tool && used.tokenFile === config.tokenFile) {
      print(`주의: ${AI_TOOL[item].label}가 ${AI_TOOL[tool].label}와 같은 AI 팀원으로 등록돼 있습니다. 누가 한 일인지 구분되지 않습니다. 도구마다 다른 AI 팀원을 붙이세요.`);
    }
    for (const line of await toolLines(item, used, env, script)) print(line);
  }
  if (!BUNDLED) return;
  print('');
  const compared = await compareWithServer(config.origin, script);
  if (compared === 'same') print('명령 파일: Mandu 서버의 것과 같습니다.');
  else if (compared === 'different') print(`명령 파일: Mandu 서버의 것과 다릅니다. 서버에서 제공하는 버전을 다시 받은 뒤 AI 도구를 다시 여세요: curl -fsS ${shellQuote(`${config.origin}/cli/mandu.mjs`)} -o ${shellQuote(script)}`);
  else print('명령 파일: Mandu 서버의 것과 같은지 확인하지 못했습니다.');
}
