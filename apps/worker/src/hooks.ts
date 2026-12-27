import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ConfigError, readToken } from './config.js';
import { scriptPath, shellQuote } from './enroll.js';
import type { HookConfig, HookEvent } from './hook.js';
import { parseStatusArgs } from './status.js';

/* `mandu hooks install`과 `mandu hooks remove`: Claude Code의 사용자 설정(~/.claude/settings.json)에 mandu hook을 더하고 뺀다.
   - 바뀔 내용을 먼저 보이고 확인을 받는다. 확인한 뒤 파일이 그사이 바뀌었으면 쓰지 않는다.
   - 이미 있는 설정과 다른 훅은 그대로 둔다. 더한 것은 명령의 모양으로 알아보고, 뺄 때 그것만 뺀다. 두 번 실행해도 겹치지 않는다.
   - 쓰기 전에 원본을 같은 폴더에 복사한다. JSON이 깨졌거나 예상한 모양이 아니면 고치지 않고 멈춘다.
   - 심볼릭 링크는 가리키는 파일을 고치고, 권한은 그대로 둔다.
   - 명령에는 토큰 파일의 경로만 적는다. 토큰의 값은 읽어서 형식만 확인하고 어디에도 적지 않는다. */

export const HOOKS_USAGE = [
  '사용법: mandu hooks install [--url <Mandu 주소(https)>] [--token-file <토큰 파일의 절대 경로>] [--print] [--yes]',
  '       mandu hooks remove [--yes]',
  '  Claude Code의 사용자 설정에 작업 과정 기록(훅)을 더하거나 뺍니다. 바뀔 내용을 먼저 보이고 확인을 받습니다.',
  '  --print는 더할 내용만 보이고 바꾸지 않습니다. --yes는 확인을 생략합니다.',
  '  주지 않은 값은 mandu status와 같이 환경 변수와 기본 자리에서 읽습니다.',
].join('\n');

interface Handler {
  type: 'command';
  command: string;
  timeout?: number;
  async?: boolean;
}

/* 도구의 이벤트마다 부를 훅. 도구를 쓴 뒤의 훅은 뒤에서 돌게 해(async) 도구를 쓸 때마다 기다리지 않는다.
   종료 훅에는 시간을 적지 않는다. 적으면 도구가 종료할 때 기다리는 시간의 한도(1.5초)가 그만큼 늘어난다. */
const EVENTS: ReadonlyArray<{ name: string; event: HookEvent; matcher?: string; options: Omit<Handler, 'type' | 'command'> }> = [
  { name: 'SessionStart', event: 'session-start', options: { timeout: 5 } },
  { name: 'PostToolUse', event: 'post-tool-use', options: { timeout: 10, async: true } },
  // 도구 사용의 승인과 MCP의 입력을 기다릴 때만. 답을 마친 뒤의 알림(idle_prompt)은 백그라운드 명령이 도는 동안에도 와서 쓰지 않는다.
  { name: 'Notification', event: 'notification', matcher: 'permission_prompt|elicitation_dialog|elicitation_url_dialog', options: { timeout: 10, async: true } },
  { name: 'Stop', event: 'stop', options: { timeout: 6 } },
  { name: 'SessionEnd', event: 'session-end', options: {} },
];

/** 이 명령이 더한 훅의 모양. 다른 훅과 겹치지 않게 인수까지 견준다. */
const OURS = / hook (?:session-start|post-tool-use|notification|stop|session-end) --url \S+ --token-file \S/;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isOurs = (handler: unknown): boolean => isObject(handler) && typeof handler.command === 'string' && OURS.test(handler.command);

/** 더할 훅. 설정 파일의 hooks 칸과 같은 모양이다. */
export function hookEntries(config: HookConfig, node: string, script: string): Record<string, Array<{ matcher?: string; hooks: Handler[] }>> {
  return Object.fromEntries(
    EVENTS.map(({ name, event, matcher, options }) => [
      name,
      [{ ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: 'command' as const, command: `${shellQuote(node)} ${shellQuote(script)} hook ${event} --url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`, ...options }] }],
    ]),
  );
}

const SHAPE = '설정 파일의 hooks가 예상한 모양이 아닙니다. 바꾸지 않았습니다. 파일을 확인한 뒤 다시 실행해 주세요.';

/** 우리 훅을 뺀 설정. 우리 것을 빼서 빈 묶음만 지우고, 원래 비어 있던 것은 그대로 둔다. */
function withoutOurs(settings: Json): { settings: Json; removed: number } {
  if (settings.hooks === undefined) return { settings, removed: 0 };
  if (!isObject(settings.hooks)) throw new ConfigError(SHAPE);
  let removed = 0;
  const hooks: Json = {};
  for (const [name, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) throw new ConfigError(SHAPE);
    let touched = false;
    const kept = groups.flatMap((group: unknown) => {
      if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      touched = true;
      const rest = group.hooks.filter((handler) => !isOurs(handler));
      removed += group.hooks.length - rest.length;
      return rest.length === 0 ? [] : [{ ...group, hooks: rest }];
    });
    if (kept.length > 0 || !touched) hooks[name] = kept;
  }
  if (removed === 0) return { settings, removed };
  const next = { ...settings };
  if (Object.keys(hooks).length === 0) delete next.hooks;
  else next.hooks = hooks;
  return { settings: next, removed };
}

/** 우리 훅을 더한 설정. 앞서 더한 것은 빼고 새로 더하므로 겹치지 않는다. */
export function withHooks(settings: Json, entries: ReturnType<typeof hookEntries>): Json {
  const clean = withoutOurs(settings).settings;
  const hooks: Json = { ...(isObject(clean.hooks) ? clean.hooks : {}) };
  for (const [name, groups] of Object.entries(entries)) hooks[name] = [...((hooks[name] as unknown[] | undefined) ?? []), ...groups];
  return { ...clean, hooks };
}
/** 지금 있는 우리 훅이 더할 것과 똑같은지. 다른 훅과의 순서는 보지 않는다. */
function sameHooks(settings: Json, entries: ReturnType<typeof hookEntries>): boolean {
  const list = (hooks: unknown) =>
    (isObject(hooks) ? Object.entries(hooks) : [])
      .flatMap(([name, groups]) => (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => (isObject(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurs).map((handler) => JSON.stringify([name, group.matcher ?? null, handler])) : [])))
      .sort()
      .join('\n');
  return list(settings.hooks) === list(entries);
}
export const withoutHooks = (settings: Json): Json => withoutOurs(settings).settings;

/** Claude Code의 사용자 설정 파일. CLAUDE_CONFIG_DIR을 쓰면 그 폴더다. */
export function settingsPath(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return join(dir !== undefined && isAbsolute(dir) ? dir : join(home, '.claude'), 'settings.json');
}

interface Loaded {
  /** 링크를 따라간 실제 파일. 아직 없으면 만들 자리다. */
  file: string;
  /** 파일의 글. 없으면 null. */
  text: string | null;
  settings: Json;
}

const absent = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT';

async function load(path: string): Promise<Loaded> {
  let file: string;
  try {
    file = await realpath(path);
  } catch (error) {
    if (!absent(error)) throw error;
    // 링크는 있는데 가리키는 파일이 없으면 만들지 않는다. 어디에 만들지는 사용자가 정한다.
    if (await lstat(path).then(() => true, () => false)) throw new ConfigError('설정 파일이 없는 파일을 가리키는 링크입니다. 바꾸지 않았습니다.');
    return { file: path, text: null, settings: {} };
  }
  if (!(await stat(file)).isFile()) throw new ConfigError('설정 파일이 일반 파일이 아닙니다. 바꾸지 않았습니다.');
  const text = await readFile(file, 'utf8');
  let settings: unknown;
  try {
    settings = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    throw new ConfigError(`설정 파일의 JSON이 깨져 있습니다(${path}). 바꾸지 않았습니다. 파일을 고친 뒤 다시 실행해 주세요.`);
  }
  if (!isObject(settings)) throw new ConfigError(SHAPE);
  return { file, text, settings };
}

/** 원래 파일의 들여쓰기와 끝 줄바꿈을 따른다. */
function render(settings: Json, before: string | null): string {
  const indent = before === null ? 2 : (/^[{[]\r?\n([ \t]+)/.exec(before.trimStart())?.[1] ?? 2);
  return JSON.stringify(settings, null, indent) + (before === null || before.endsWith('\n') ? '\n' : '');
}

/** 원본을 복사해 두고 새 내용으로 바꾼다. 복사한 파일의 경로를 돌려준다(원본이 없었으면 null). */
async function save(loaded: Loaded, next: string, now: Date): Promise<string | null> {
  const { file, text } = loaded;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  let mode = 0o600;
  let backup: string | null = null;
  if (text !== null) {
    const info = await stat(file);
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new ConfigError('설정 파일의 소유자가 이 사용자가 아닙니다. 바꾸지 않았습니다.');
    await access(file, constants.W_OK).catch(() => {
      throw new ConfigError('설정 파일이 읽기 전용입니다. 바꾸지 않았습니다.');
    });
    mode = info.mode & 0o777;
    backup = `${file}.mandu-backup-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(2).toString('hex')}`;
    await copyFile(file, backup, constants.COPYFILE_EXCL);
  }
  const temp = `${file}.mandu-${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(temp, 'wx', mode);
    try {
      await handle.writeFile(next, 'utf8');
      // umask와 상관없이 원래의 권한을 그대로 둔다.
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
    // 내용을 보이고 확인을 받는 사이에 다른 프로그램이 파일을 바꿨으면 덮어쓰지 않는다.
    if ((await readFile(file, 'utf8').catch((error: unknown) => (absent(error) ? null : Promise.reject(error)))) !== text) {
      throw new ConfigError('확인하는 사이에 설정 파일이 바뀌었습니다. 바꾸지 않았습니다. 다시 실행해 주세요.');
    }
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    if (backup !== null) await rm(backup, { force: true });
    throw error;
  }
  return backup;
}

/** shellQuote로 적은 명령의 앞 두 값(Node와 명령 파일)을 되돌린다. */
function programOf(command: string): string[] {
  const words: string[] = [];
  let rest = command;
  while (words.length < 2) {
    const word = /^(?:'[^']*'|\\'|[^\s'\\])+/.exec(rest)?.[0];
    if (word === undefined) return [];
    words.push(word.replace(/'([^']*)'|\\(')/g, (_whole, quoted: string | undefined, escaped: string | undefined) => quoted ?? escaped ?? ''));
    rest = rest.slice(word.length).trimStart();
  }
  return words;
}

/** 훅이 부르는 Node와 명령 파일 가운데 지금 없는 것. Node 버전을 지우면 훅이 돌지 못하고 도구가 실패 알림을 보인다. */
export async function missingPrograms(path: string = settingsPath()): Promise<string[]> {
  const { hooks } = (await load(path)).settings;
  const commands = Object.values(isObject(hooks) ? hooks : {}).flatMap((groups) =>
    (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => (isObject(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurs).map((handler) => (handler as Handler).command) : [])),
  );
  const missing = new Set<string>();
  for (const command of new Set(commands)) {
    const [node, script] = programOf(command);
    if (node !== undefined) await access(node, constants.X_OK).catch(() => missing.add(node));
    if (script !== undefined) await access(script, constants.R_OK).catch(() => missing.add(script));
  }
  return [...missing];
}

/** 이 서버의 Claude Code에 훅이 더해져 있는지. partial은 일부만 있거나 다른 주소나 토큰 파일을 가리키는 것이다. */
export async function hooksState(config: HookConfig, path: string = settingsPath()): Promise<'installed' | 'partial' | 'none' | 'unreadable'> {
  try {
    const { hooks } = (await load(path)).settings;
    if (!isObject(hooks)) return 'none';
    const target = `--url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`;
    const commands = Object.entries(hooks).flatMap(([name, groups]) =>
      Array.isArray(groups) ? groups.flatMap((group: unknown) => (isObject(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurs).map((handler) => ({ name, command: (handler as Handler).command })) : [])) : [],
    );
    if (commands.length === 0) return 'none';
    return EVENTS.every(({ name, event }) => commands.some((item) => item.name === name && item.command.endsWith(` hook ${event} ${target}`))) ? 'installed' : 'partial';
  } catch {
    return 'unreadable';
  }
}

/** 훅을 설치하는 명령. `mandu enroll`이 끝에 보인다. 경로만 들어가고 토큰의 값은 들어가지 않는다. */
export const hooksInstallCommand = (config: HookConfig, node: string, script: string): string =>
  `${shellQuote(node)} ${shellQuote(script)} hooks install --url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`;

export interface HooksIo {
  print(line: string): void;
  /** 확인을 받는다. 물을 수 없으면(터미널이 아니면) null. */
  confirm(question: string): Promise<boolean | null>;
  now(): Date;
}

const terminal: HooksIo = {
  print: (line) => void process.stdout.write(`${line}\n`),
  confirm: async (question) => {
    if (process.stdin.isTTY !== true) return null;
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return /^(y|yes|예|네)$/i.test((await prompt.question(question)).trim());
    } finally {
      prompt.close();
    }
  },
  now: () => new Date(),
};

export async function runHooks(args: readonly string[], env: Record<string, string | undefined>, io: HooksIo = terminal): Promise<void> {
  const [action, ...rest] = args;
  const flags = new Set<string>(rest.filter((item) => item === '--yes' || item === '--print'));
  const options = rest.filter((item) => !flags.has(item));
  if ((action !== 'install' && action !== 'remove') || (action === 'remove' && (options.length > 0 || flags.has('--print')))) throw new ConfigError('받지 않는 인수가 있습니다.');
  const path = settingsPath(env);
  let next: Json;
  let loaded: Loaded;
  if (action === 'install') {
    const config = parseStatusArgs(options, env);
    // 토큰 파일이 없거나 형식이 다르면 훅이 조용히 아무 일도 하지 않는다. 설치할 때 알린다. 읽은 값은 버린다.
    await readToken(config.tokenFile);
    const entries = hookEntries(config, process.execPath, scriptPath());
    if (flags.has('--print')) return io.print(JSON.stringify({ hooks: entries }, null, 2));
    loaded = await load(path);
    next = withHooks(loaded.settings, entries);
    if (sameHooks(loaded.settings, entries)) return io.print(`이미 설치돼 있습니다. 바꾼 것이 없습니다: ${path}`);
    const replaced = withoutOurs(loaded.settings).removed;
    io.print(`바꿀 파일: ${path}${loaded.text === null ? ' (새로 만듭니다)' : ''}`);
    if (replaced > 0) io.print(`앞서 더한 Mandu 훅 ${replaced}개를 아래 내용으로 바꿉니다.`);
    io.print('더할 내용(다른 설정과 훅은 그대로 둡니다):');
    io.print(JSON.stringify({ hooks: entries }, null, 2));
    io.print('Mandu로 보내는 것: 업무, 대화를 구분하는 값(원래 번호를 알 수 없음), 도구 종류, 신호 종류와 시각. 대화, 명령, 코드, 파일 이름, 폴더는 보내지 않습니다.');
    io.print('새 대화를 열 때마다 이 AI 팀원의 진행 중 업무를 Mandu에 물어봅니다. 업무에 이어진 적이 없는 대화는 구분하는 값을 보내지 않습니다.');
    io.print('비대화형 실행(claude -p, Agent SDK)에는 업무 글과 진행 상황 요청을 넣지 않습니다. 대화형에서도 끄려면 환경 변수 MANDU_HOOKS_QUIET=1을 줍니다.');
  } else {
    loaded = await load(path);
    const { settings, removed } = withoutOurs(loaded.settings);
    if (removed === 0) return io.print(`Mandu 훅이 없습니다. 바꾼 것이 없습니다: ${path}`);
    next = settings;
    io.print(`바꿀 파일: ${path}`);
    io.print(`Mandu 훅 ${removed}개를 뺍니다. 다른 설정과 훅은 그대로 둡니다.`);
  }
  if (!flags.has('--yes')) {
    const answer = await io.confirm('적용할까요? [y/N] ');
    if (answer === null) throw new ConfigError('확인을 받을 수 없어 바꾸지 않았습니다. 내용을 확인했으면 --yes를 붙여 다시 실행해 주세요.');
    if (!answer) return io.print('그만두었습니다. 아무것도 바꾸지 않았습니다.');
  }
  const backup = await save(loaded, render(next, loaded.text), io.now());
  io.print(action === 'install' ? '적용했습니다. 새로 여는 Claude Code 대화부터 기록합니다.' : '뺐습니다.');
  if (backup !== null) io.print(`원본: ${backup}`);
  if (action === 'install') io.print(`되돌리기: ${shellQuote(process.execPath)} ${shellQuote(scriptPath())} hooks remove`);
}
