import { execFile } from 'node:child_process';
import { copyFile, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AI_TOOL, type AiTool, toolOption } from './ai-tools.js';
import { ConfigError, readToken } from './config.js';
import { backupPath, confirmed, type Io, isObject, type Json, load, render, save, SHAPE, terminal } from './config-file.js';
import { mcpAddCommand, scriptPath, shellQuote } from './enroll.js';
import type { HookConfig } from './hook.js';
import { codexHome } from './hooks.js';
import { parseStatusArgs, takeTool } from './status.js';

/* `mandu mcp install`과 `mandu mcp remove`: AI 도구에 Mandu 업무 도구(MCP 서버)를 사용자 범위로 등록하고 뺀다.
     Claude Code, Codex   도구의 정식 명령(claude mcp, codex mcp)을 확인을 받고 실행한다. 설정 파일을 직접 고치지 않는다
     Antigravity          정식 명령(agy)이 원격 서버 방식에는 없어 ~/.gemini/config/mcp_config.json을 고친다. 파일을 고치는 규칙은 config-file.ts에 있다
   - 이름은 mandu다. 같은 이름의 다른 등록이 있으면 바꾸지 않고 멈춘다. 다른 이름의 등록은 그대로 둔다.
   - 등록에는 주소와 토큰 파일의 경로만 들어간다. 토큰의 값은 읽어서 형식만 확인한다.
   - 설정 파일에는 다른 서비스의 비밀값이 있다. 이름과 Mandu의 등록만 보고, 읽은 내용을 화면에 싣지 않는다. */

export const MCP_USAGE = [
  '사용법: mandu mcp install [--tool claude|codex|antigravity] [--url <Mandu 주소(https)>] [--token-file <토큰 파일의 절대 경로>] [--print] [--yes]',
  '       mandu mcp remove [--tool claude|codex|antigravity] [--yes]',
  '  AI 도구에 Mandu 업무 도구를 등록하거나 뺍니다. --tool을 주지 않으면 Claude Code입니다. 할 일을 먼저 보이고 확인을 받습니다.',
  '  --print는 실행할 명령이나 더할 내용만 보입니다. --yes는 확인을 생략합니다.',
].join('\n');

const NAME = 'mandu';

export interface Registration {
  /** 같은 이름이지만 이 명령이 만든 모양이 아니면 null. */
  target: HookConfig | null;
  /** 모든 폴더가 아니라 어느 폴더에만 등록한 것인지(Claude Code의 local 범위). */
  local: boolean;
}
export interface McpState {
  registration: Registration | null;
  /** 이름이 mandu로 시작하는 다른 등록. */
  others: string[];
}

const targetOf = (entry: unknown): HookConfig | null => {
  const env = isObject(entry) && isObject(entry.env) ? entry.env : {};
  return typeof env.MANDU_URL === 'string' && typeof env.MANDU_TOKEN_FILE === 'string' ? { origin: env.MANDU_URL, tokenFile: env.MANDU_TOKEN_FILE } : null;
};
const similar = (names: string[]) => names.filter((name) => name !== NAME && /^mandu/i.test(name));

export const antigravityMcpPath = (home: string = homedir()): string => join(home, '.gemini', 'config', 'mcp_config.json');

/** TOML의 글 값 하나. `codex mcp add`가 적는 모양(큰따옴표, 작은따옴표)만 읽는다. */
function tomlText(section: string, key: string): string | undefined {
  const match = new RegExp(`(?:^|[{,\\s])${key}\\s*=\\s*(?:"((?:[^"\\\\\\n]|\\\\.)*)"|'([^'\\n]*)')`, 'm').exec(section);
  if (match === null) return undefined;
  if (match[2] !== undefined) return match[2];
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return undefined;
  }
}

/** config.toml에서 MCP 서버의 이름과 mandu의 등록만 찾는다. 다른 서버의 값은 보지 않는다. */
export function codexRegistration(text: string): McpState {
  const names = new Set<string>();
  let ours = '';
  for (const part of text.split(/^(?=\s*\[)/m)) {
    const name = /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*(?:\.[^\]]*)?\]/.exec(part);
    const found = name?.[1] ?? name?.[2] ?? name?.[3];
    if (found === undefined) continue;
    names.add(found);
    if (found === NAME) ours += part;
  }
  const origin = tomlText(ours, 'MANDU_URL');
  const tokenFile = tomlText(ours, 'MANDU_TOKEN_FILE');
  return { registration: names.has(NAME) ? { target: origin !== undefined && tokenFile !== undefined ? { origin, tokenFile } : null, local: false } : null, others: similar([...names]) };
}

/** 도구에 등록된 Mandu를 찾는다. 설정 파일이 없으면 등록되지 않은 것이고, 읽을 수 없으면 오류를 낸다. */
export async function mcpState(tool: AiTool, env: Record<string, string | undefined> = process.env, home: string = homedir()): Promise<McpState> {
  if (tool === 'codex') {
    const text = await readFile(join(codexHome(env, home), 'config.toml'), 'utf8').catch((error: unknown) => ((error as { code?: unknown }).code === 'ENOENT' ? '' : Promise.reject(error)));
    return codexRegistration(text);
  }
  const dir = env.CLAUDE_CONFIG_DIR;
  const { settings } = await load(tool === 'antigravity' ? antigravityMcpPath(home) : join(dir !== undefined && isAbsolute(dir) ? dir : home, '.claude.json'));
  const servers = (value: unknown): Json => (isObject(value) && isObject(value.mcpServers) ? value.mcpServers : {});
  const everywhere = servers(settings);
  if (Object.hasOwn(everywhere, NAME) || tool === 'antigravity') {
    return { registration: Object.hasOwn(everywhere, NAME) ? { target: targetOf(everywhere[NAME]), local: false } : null, others: similar(Object.keys(everywhere)) };
  }
  const local = Object.values(isObject(settings.projects) ? settings.projects : {}).map(servers).find((item) => Object.hasOwn(item, NAME));
  return { registration: local === undefined ? null : { target: targetOf(local[NAME]), local: true }, others: similar(Object.keys(everywhere)) };
}

export const mcpInstallCommand = (config: HookConfig, node: string, script: string, tool: AiTool): string =>
  `${shellQuote(node)} ${shellQuote(script)} mcp install${toolOption(tool)} --url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`;

/** 실행할 정식 명령. 셸을 거치지 않고 인수로 넘긴다. */
export function addArgs(tool: 'claude' | 'codex', config: HookConfig, node: string, script: string): string[] {
  const values = [`MANDU_URL=${config.origin}`, `MANDU_TOKEN_FILE=${config.tokenFile}`];
  return tool === 'claude'
    ? ['mcp', 'add', '--scope', 'user', NAME, ...values.flatMap((value) => ['-e', value]), '--', node, script, 'mcp']
    : ['mcp', 'add', NAME, ...values.flatMap((value) => ['--env', value]), '--', node, script, 'mcp'];
}

/** 도구의 명령을 실행한다. 출력은 버리고 끝난 값만 본다. 'missing'은 명령이 없는 것이다. */
export type RunTool = (command: string, args: string[], env: Record<string, string | undefined>) => Promise<'ok' | 'failed' | 'missing'>;
const runTool: RunTool = (command, args, env) =>
  new Promise((resolve) => {
    execFile(command, args, { env: env as NodeJS.ProcessEnv, timeout: 60_000 }, (error) => resolve(error === null ? 'ok' : (error as { code?: unknown }).code === 'ENOENT' ? 'missing' : 'failed'));
  });

async function runOfficial(tool: 'claude' | 'codex', args: string[], env: Record<string, string | undefined>, io: Io, run: RunTool): Promise<void> {
  if (tool === 'codex') {
    // codex는 원본을 남기지 않는다. 같은 권한으로 복사해 둔다.
    const file = join(codexHome(env), 'config.toml');
    const backup = backupPath(file, io.now());
    if (await copyFile(file, backup).then(() => true, () => false)) io.print(`원본: ${backup}`);
  }
  const line = [tool, ...args].map(shellQuote).join(' ');
  const done = await run(tool, args, env);
  if (done === 'missing') throw new ConfigError(`${tool} 명령을 찾지 못했습니다. ${tool}이 설치된 터미널에서 직접 실행해 주세요: ${line}`);
  if (done === 'failed') throw new ConfigError(`${tool} 명령이 실패했습니다. 직접 실행해 이유를 확인해 주세요: ${line}`);
}

const AFTER: Record<AiTool, string> = {
  claude: '확인: claude mcp list',
  codex: '확인: codex mcp list. 새로 여는 Codex 대화부터 도구가 보입니다.',
  antigravity: '확인: Antigravity의 Plugins > Installed > MCP Servers에 mandu가 보이는지 봅니다. 보이지 않으면 목록을 새로 고치거나 새 대화를 엽니다.',
};

export async function runMcpSetup(args: readonly string[], env: Record<string, string | undefined>, io: Io = terminal, run: RunTool = runTool): Promise<void> {
  const [action, ...rest] = args;
  const flags = new Set<string>(rest.filter((item) => item === '--yes' || item === '--print'));
  const { tool = 'claude', rest: options } = takeTool(rest.filter((item) => !flags.has(item)));
  if (action !== 'install' && (action !== 'remove' || options.length > 0 || flags.has('--print'))) throw new ConfigError('받지 않는 인수가 있습니다.');
  const { label } = AI_TOOL[tool];
  const clash = `${label}에 mandu라는 이름의 다른 MCP 서버가 이미 있습니다. 바꾸지 않았습니다. 그 등록을 확인하고 이름을 바꾸거나 뺀 뒤 다시 실행해 주세요.`;

  if (action === 'remove') {
    const { registration } = await mcpState(tool, env);
    if (registration === null || (registration.local && tool === 'claude')) return io.print(`${label}에 사용자 범위로 등록한 mandu가 없습니다. 바꾼 것이 없습니다.`);
    if (registration.target === null) throw new ConfigError(clash);
    if (tool === 'antigravity') {
      const path = antigravityMcpPath();
      const loaded = await load(path);
      const servers = { ...(loaded.settings.mcpServers as Json) };
      delete servers[NAME];
      io.print(`바꿀 파일: ${path}`);
      io.print('mandu 등록을 뺍니다. 다른 MCP 서버는 그대로 둡니다.');
      if (!(await confirmed(io, flags.has('--yes')))) return;
      const backup = await save(loaded, render({ ...loaded.settings, mcpServers: servers }, loaded.text), io.now());
      if (backup !== null) io.print(`원본: ${backup}`);
    } else {
      const command = tool === 'claude' ? ['mcp', 'remove', '--scope', 'user', NAME] : ['mcp', 'remove', NAME];
      io.print(`실행할 명령: ${[tool, ...command].join(' ')}`);
      if (!(await confirmed(io, flags.has('--yes')))) return;
      await runOfficial(tool, command, env, io, run);
    }
    return io.print('뺐습니다.');
  }

  const config = parseStatusArgs(options, env, undefined, tool);
  // 토큰 파일이 없거나 형식이 다르면 등록해도 도구가 시작하지 못한다. 읽은 값은 버린다.
  await readToken(config.tokenFile);
  const [node, script] = [process.execPath, scriptPath()];
  const entry = { command: node, args: [script, 'mcp'], env: { MANDU_URL: config.origin, MANDU_TOKEN_FILE: config.tokenFile } };
  const plan = tool === 'antigravity' ? JSON.stringify({ mcpServers: { [NAME]: entry } }, null, 2) : mcpAddCommand(config, node, script, tool);
  if (flags.has('--print')) return io.print(plan);

  const { registration, others } = await mcpState(tool, env);
  if (registration !== null && registration.target === null) throw new ConfigError(clash);
  const same = registration?.target?.origin === config.origin && registration.target.tokenFile === config.tokenFile;
  for (const name of others) io.print(`참고: ${label}에 이름이 비슷한 MCP 서버 ${JSON.stringify(name)}가 이미 있습니다. 그대로 두며, 도구 이름에 서버 이름이 붙어 서로 겹치지 않습니다.`);
  if (tool === 'antigravity') {
    const path = antigravityMcpPath();
    const loaded = await load(path);
    const before = loaded.settings.mcpServers ?? {};
    if (!isObject(before)) throw new ConfigError(SHAPE);
    // 앞서 등록한 것의 다른 칸(꺼 둠, 시간 제한, 도구별 설정)은 지킨다.
    const next = { ...loaded.settings, mcpServers: { ...before, [NAME]: { ...(isObject(before[NAME]) ? before[NAME] : {}), ...entry } } };
    if (JSON.stringify(next) === JSON.stringify(loaded.settings)) return io.print(`이미 등록돼 있습니다. 바꾼 것이 없습니다: ${path}`);
    io.print(`바꿀 파일: ${path}${loaded.text === null ? ' (새로 만듭니다)' : ''}`);
    io.print(registration === null ? '더할 내용(다른 MCP 서버는 그대로 둡니다):' : '앞서 등록한 mandu를 아래 내용으로 바꿉니다:');
    io.print(plan);
    if (!(await confirmed(io, flags.has('--yes')))) return;
    const backup = await save(loaded, render(next, loaded.text), io.now());
    if (backup !== null) io.print(`원본: ${backup}`);
  } else {
    if (same && !registration!.local) return io.print(`이미 등록돼 있습니다. 바꾼 것이 없습니다. ${AFTER[tool]}`);
    // claude는 같은 이름이 있으면 더하지 않는다. 지우는 것은 사용자가 정한다.
    if (tool === 'claude' && registration !== null && !registration.local) {
      throw new ConfigError('Claude Code에 다른 주소나 토큰 파일로 등록한 mandu가 있습니다. 바꾸지 않았습니다. mandu mcp remove로 뺀 뒤 다시 실행해 주세요.');
    }
    io.print(registration === null || registration.local ? '실행할 명령:' : '앞서 등록한 mandu를 바꿉니다. 실행할 명령:');
    io.print(plan);
    if (!(await confirmed(io, flags.has('--yes')))) return;
    await runOfficial(tool, addArgs(tool, config, node, script), env, io, run);
  }
  io.print(`등록했습니다. ${AFTER[tool]}`);
  io.print(`되돌리기: ${shellQuote(node)} ${shellQuote(script)} mcp remove${toolOption(tool)}`);
}
