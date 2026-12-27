import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AI_TOOL, type AiTool, toolOption } from './ai-tools.js';
import { ConfigError, readToken } from './config.js';
import { confirmed, type Io, isObject, type Json, load, render, save, SHAPE, terminal } from './config-file.js';
import { scriptPath, shellQuote } from './enroll.js';
import type { HookConfig, HookEvent } from './hook.js';
import { parseStatusArgs, sharedTokenFile, takeTool } from './status.js';

/* `mandu hooks install`과 `mandu hooks remove`: AI 도구의 사용자 설정에 mandu hook을 더하고 뺀다.
     Claude Code   ~/.claude/settings.json의 hooks
     Codex         $CODEX_HOME/hooks.json(기본 ~/.codex)의 hooks. 설치한 뒤 사용자가 Codex에서 훅을 확인하고 신뢰해야 켜진다. 그 확인을 대신하지 않는다
     Antigravity   ~/.gemini/config/hooks.json의 mandu-activity
   - 바뀔 내용을 먼저 보이고 확인을 받는다. 파일을 고치는 규칙은 config-file.ts에 있다.
   - 이미 있는 설정과 다른 훅은 그대로 둔다. 더한 것은 명령의 모양으로 알아보고, 뺄 때 그것만 뺀다. 두 번 실행해도 겹치지 않는다.
   - 다른 훅의 뒤에 더한다. Codex는 훅의 순서로 신뢰를 기억하므로 앞에 넣으면 다른 훅의 신뢰가 풀린다.
   - 명령에는 토큰 파일의 경로만 적는다. 토큰의 값은 읽어서 형식만 확인하고 어디에도 적지 않는다. */

export const HOOKS_USAGE = [
  '사용법: mandu hooks install [--tool claude|codex|antigravity] [--url <Mandu 주소(https)>] [--token-file <토큰 파일의 절대 경로>] [--print] [--yes]',
  '       mandu hooks remove [--tool claude|codex|antigravity] [--yes]',
  '  AI 도구의 사용자 설정에 작업 과정 기록(훅)을 더하거나 뺍니다. --tool을 주지 않으면 Claude Code입니다. 바뀔 내용을 먼저 보이고 확인을 받습니다.',
  '  --print는 더할 내용만 보이고 바꾸지 않습니다. --yes는 확인을 생략합니다.',
  '  주지 않은 값은 mandu status와 같이 환경 변수와 기본 자리에서 읽습니다.',
].join('\n');

interface Handler {
  type: 'command';
  command: string;
  timeout?: number;
  async?: boolean;
  additionalContextLimit?: number;
}
interface Hooked {
  name: string;
  event: HookEvent;
  matcher?: string;
  /** Antigravity에서 묶음 없이 바로 적는 이벤트. */
  flat?: boolean;
  options: Omit<Handler, 'type' | 'command'>;
}

/* 도구의 이벤트마다 부를 훅. 도구를 쓴 뒤의 훅은 뒤에서 돌게 해(async) 도구를 쓸 때마다 기다리지 않는다. */
const EVENTS: Record<AiTool, readonly Hooked[]> = {
  claude: [
    { name: 'SessionStart', event: 'session-start', options: { timeout: 5 } },
    { name: 'PostToolUse', event: 'post-tool-use', options: { timeout: 10, async: true } },
    // 도구 사용의 승인과 MCP의 입력을 기다릴 때만. 답을 마친 뒤의 알림(idle_prompt)은 백그라운드 명령이 도는 동안에도 와서 쓰지 않는다.
    { name: 'Notification', event: 'notification', matcher: 'permission_prompt|elicitation_dialog|elicitation_url_dialog', options: { timeout: 10, async: true } },
    { name: 'Stop', event: 'stop', options: { timeout: 6 } },
    // 시간을 적지 않는다. 적으면 도구가 종료할 때 기다리는 시간의 한도(1.5초)가 그만큼 늘어난다.
    { name: 'SessionEnd', event: 'session-end', options: {} },
  ],
  codex: [
    // 전달할 글의 기본 한도는 2,500토큰(한글 약 3,300자)이고 넘으면 가운데가 잘린다. 글의 상한(6,000자)이 들어가게 늘린다.
    { name: 'SessionStart', event: 'session-start', options: { timeout: 5, additionalContextLimit: 6000 } },
    { name: 'PostToolUse', event: 'post-tool-use', options: { timeout: 10, async: true } },
    { name: 'PermissionRequest', event: 'notification', options: { timeout: 10, async: true } },
    { name: 'PreToolUse', event: 'notification', matcher: '^request_user_input$', options: { timeout: 10, async: true } },
    // 기본은 1초이고 3초까지 줄 수 있다.
    { name: 'Interrupt', event: 'interrupt', options: { timeout: 3, async: true } },
    { name: 'Stop', event: 'stop', options: { timeout: 6 } },
    { name: 'SessionEnd', event: 'session-end', options: { timeout: 3 } },
  ],
  // 뒤에서 도는 훅, 승인 요청, 압축, 종료의 이벤트가 없다.
  antigravity: [
    { name: 'SessionStart', event: 'session-start', flat: true, options: { timeout: 5 } },
    { name: 'PreToolUse', event: 'notification', matcher: 'ask_question', options: { timeout: 4 } },
    { name: 'PostToolUse', event: 'post-tool-use', matcher: '*', options: { timeout: 4 } },
    { name: 'Stop', event: 'stop', flat: true, options: { timeout: 6 } },
  ],
};

/** Antigravity의 hooks.json에서 우리 훅을 두는 이름. */
const ANTIGRAVITY_NAME = 'mandu-activity';

/** 이 명령이 더한 훅의 모양. 다른 훅과 겹치지 않게 인수까지 견준다. */
const OURS = / hook (?:session-start|post-tool-use|notification|interrupt|stop|session-end)(?: --tool [a-z]+)? --url \S+ --token-file \S/;
const isOurs = (handler: unknown): handler is Handler => isObject(handler) && typeof handler.command === 'string' && OURS.test(handler.command);

type Entries = Record<string, unknown[]>;

const hookCommandTail = (config: HookConfig, tool: AiTool, event: HookEvent): string => ` hook ${event}${toolOption(tool)} --url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`;

/** 더할 훅. 이벤트 이름마다 묶음의 목록이다. */
export function hookEntries(config: HookConfig, node: string, script: string, tool: AiTool = 'claude'): Entries {
  return Object.fromEntries(
    EVENTS[tool].map(({ name, event, matcher, flat, options }) => {
      const handler: Handler = { type: 'command', command: `${shellQuote(node)} ${shellQuote(script)}${hookCommandTail(config, tool, event)}`, ...options };
      return [name, [flat === true ? handler : { ...(matcher === undefined ? {} : { matcher }), hooks: [handler] }]];
    }),
  );
}

/** 이벤트의 표에서 우리 훅을 뺀 것. 우리 것을 빼서 빈 묶음만 지우고, 원래 비어 있던 것은 그대로 둔다. */
function stripEvents(events: Json, keep: (key: string) => boolean): { events: Json; removed: number } {
  let removed = 0;
  const next: Json = {};
  for (const [name, groups] of Object.entries(events)) {
    if (keep(name)) {
      next[name] = groups;
      continue;
    }
    if (!Array.isArray(groups)) throw new ConfigError(SHAPE);
    let touched = false;
    const kept = groups.flatMap((group: unknown) => {
      if (isOurs(group)) {
        touched = true;
        removed += 1;
        return [];
      }
      if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      touched = true;
      const rest = group.hooks.filter((handler) => !isOurs(handler));
      removed += group.hooks.length - rest.length;
      return rest.length === 0 ? [] : [{ ...group, hooks: rest }];
    });
    if (kept.length > 0 || !touched) next[name] = kept;
  }
  return { events: next, removed };
}

/** 우리 훅을 뺀 설정. */
function withoutOurs(settings: Json, tool: AiTool): { settings: Json; removed: number } {
  if (tool === 'antigravity') {
    let removed = 0;
    const next: Json = {};
    for (const [name, spec] of Object.entries(settings)) {
      if (!isObject(spec)) throw new ConfigError(SHAPE);
      const stripped = stripEvents(spec, (key) => key === 'enabled');
      removed += stripped.removed;
      // 우리 훅만 있던 이름은 켜고 끄는 값과 함께 지운다.
      if (stripped.removed === 0 || Object.keys(stripped.events).some((key) => key !== 'enabled')) next[name] = stripped.events;
    }
    return { settings: next, removed };
  }
  if (settings.hooks === undefined) return { settings, removed: 0 };
  if (!isObject(settings.hooks)) throw new ConfigError(SHAPE);
  const { events, removed } = stripEvents(settings.hooks, () => false);
  if (removed === 0) return { settings, removed };
  const next = { ...settings };
  if (Object.keys(events).length === 0) delete next.hooks;
  else next.hooks = events;
  return { settings: next, removed };
}

/** 바꿀 자리를 표시하는 열쇠. 설정 파일에는 나타나지 않는다. */
const PLACE = Symbol('place');

/** 우리 훅을 더한 설정. 앞서 더한 것은 빼고 새로 더하므로 겹치지 않는다. */
export function withHooks(given: Json, entries: Entries, tool: AiTool = 'claude'): Json {
  const key = tool === 'antigravity' ? ANTIGRAVITY_NAME : 'hooks';
  // 모양을 먼저 확인한다. 예상과 다르면 여기서 멈춘다.
  withoutOurs(given, tool);
  // 앞서 더한 것은 있던 자리에서 바꾼다. 뺐다가 뒤에 더하면 다른 훅의 순서가 바뀌어 Codex가 그 훅의 신뢰를 푼다.
  const placed = new Set<string>();
  let settings = given;
  if (isObject(given[key])) {
    const spec: Json = { ...given[key] };
    for (const [name, [entry]] of Object.entries(entries)) {
      const groups = spec[name];
      if (!Array.isArray(groups)) continue;
      const at = groups.findIndex((group: unknown) => isOurs(group) || (isObject(group) && Array.isArray(group.hooks) && group.hooks.length === 1 && isOurs(group.hooks[0])));
      if (at === -1) continue;
      spec[name] = groups.map((group: unknown, index) => (index === at ? { [PLACE]: entry } : group));
      placed.add(name);
    }
    settings = { ...given, [key]: spec };
  }
  const clean = withoutOurs(settings, tool).settings;
  const hooks: Json = { ...(isObject(clean[key]) ? clean[key] : {}) };
  if (tool === 'antigravity' && isObject(given[key]) && placed.size > 0) delete hooks.enabled;
  for (const name of placed) hooks[name] = (hooks[name] as unknown[]).map((group) => (isObject(group) && PLACE in group ? group[PLACE] : group));
  for (const [name, groups] of Object.entries(entries)) if (!placed.has(name)) hooks[name] = [...((hooks[name] as unknown[] | undefined) ?? []), ...groups];
  return { ...clean, [key]: hooks };
}
export const withoutHooks = (settings: Json, tool: AiTool = 'claude'): Json => withoutOurs(settings, tool).settings;

interface Found {
  event: string;
  matcher: unknown;
  handler: Handler;
  /** 꺼 둔 훅인지(Antigravity의 enabled). */
  off: boolean;
}
/** 설정에 있는 우리 훅. */
function foundHooks(settings: Json, tool: AiTool): Found[] {
  const specs = tool === 'antigravity' ? Object.values(settings) : [settings.hooks];
  return specs.filter(isObject).flatMap((spec) =>
    Object.entries(spec).flatMap(([event, groups]) =>
      (Array.isArray(groups) ? groups : []).flatMap((group: unknown): Found[] => {
        const off = tool === 'antigravity' && spec.enabled === false;
        if (isOurs(group)) return [{ event, matcher: null, handler: group, off }];
        return isObject(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurs).map((handler) => ({ event, matcher: group.matcher ?? null, handler, off })) : [];
      }),
    ),
  );
}
/** 지금 있는 우리 훅이 더할 것과 똑같은지. 다른 훅과의 순서는 보지 않는다. */
function sameHooks(settings: Json, entries: Entries, tool: AiTool): boolean {
  const list = (value: Json) => foundHooks(value, tool).map((item) => JSON.stringify(item)).sort().join('\n');
  return list(settings) === list(withHooks({}, entries, tool));
}

/** 도구의 사용자 설정 가운데 훅이 들어가는 파일. */
export function settingsPath(env: Record<string, string | undefined> = process.env, home: string = homedir(), tool: AiTool = 'claude'): string {
  if (tool === 'antigravity') return join(home, '.gemini', 'config', 'hooks.json');
  if (tool === 'codex') return join(codexHome(env, home), 'hooks.json');
  const dir = env.CLAUDE_CONFIG_DIR;
  return join(dir !== undefined && isAbsolute(dir) ? dir : join(home, '.claude'), 'settings.json');
}
/** Codex의 사용자 폴더. */
export function codexHome(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const dir = env.CODEX_HOME;
  return dir !== undefined && isAbsolute(dir) ? dir : join(home, '.codex');
}

/** shellQuote로 적은 명령을 값으로 되돌린다. 읽을 수 없는 모양이면 빈 목록이다. */
function wordsOf(command: string): string[] {
  const words: string[] = [];
  let rest = command;
  while (rest !== '') {
    const word = /^(?:'[^']*'|\\'|[^\s'\\])+/.exec(rest)?.[0];
    if (word === undefined) return [];
    words.push(word.replace(/'([^']*)'|\\(')/g, (_whole, quoted: string | undefined, escaped: string | undefined) => quoted ?? escaped ?? ''));
    rest = rest.slice(word.length).trimStart();
  }
  return words;
}

/** 훅이 부르는 Node와 명령 파일 가운데 지금 없는 것. Node 버전을 지우면 훅이 돌지 못하고 도구가 실패 알림을 보인다. */
export async function missingPrograms(path: string = settingsPath(), tool: AiTool = 'claude'): Promise<string[]> {
  const missing = new Set<string>();
  for (const command of new Set(foundHooks((await load(path)).settings, tool).map((item) => item.handler.command))) {
    const [node, script] = wordsOf(command);
    if (node !== undefined) await access(node, constants.X_OK).catch(() => missing.add(node));
    if (script !== undefined) await access(script, constants.R_OK).catch(() => missing.add(script));
  }
  return [...missing];
}

export type HooksState = 'installed' | 'partial' | 'none' | 'unreadable';

/** 이 서버의 AI 도구에 훅이 더해져 있는지. partial은 일부만 있거나, 꺼 두었거나, 다른 주소나 토큰 파일을 가리키는 것이다. */
export async function hooksState(config: HookConfig, path: string = settingsPath(), tool: AiTool = 'claude'): Promise<HooksState> {
  try {
    const found = foundHooks((await load(path)).settings, tool);
    if (found.length === 0) return 'none';
    return EVENTS[tool].every(({ name, event }) => found.some((item) => !item.off && item.event === name && item.handler.command.endsWith(hookCommandTail(config, tool, event)))) ? 'installed' : 'partial';
  } catch {
    return 'unreadable';
  }
}

/** 설정에 있는 우리 훅이 가리키는 토큰 파일. 읽을 수 없으면 빈 목록이다. */
export async function hookTokenFiles(path: string, tool: AiTool): Promise<string[]> {
  const found = await load(path).then(({ settings }) => foundHooks(settings, tool), () => []);
  return [...new Set(found.map((item) => wordsOf(item.handler.command).at(-1) ?? ''))].filter((file) => isAbsolute(file));
}

/** 훅을 설치하는 명령. `mandu enroll`이 끝에 보인다. 경로만 들어가고 토큰의 값은 들어가지 않는다. */
export const hooksInstallCommand = (config: HookConfig, node: string, script: string, tool: AiTool = 'claude'): string =>
  `${shellQuote(node)} ${shellQuote(script)} hooks install${toolOption(tool)} --url ${shellQuote(config.origin)} --token-file ${shellQuote(config.tokenFile)}`;

/** 설치하기 전에 알릴 것: 비대화형 실행과 도구마다 다른 점. */
const NOTES: Record<AiTool, readonly string[]> = {
  claude: ['비대화형 실행(claude -p, Agent SDK)에는 업무 글과 진행 상황 요청을 넣지 않습니다. 대화형에서도 끄려면 환경 변수 MANDU_HOOKS_QUIET=1을 줍니다.'],
  codex: ['비대화형 실행(codex exec)에는 업무 글과 진행 상황 요청을 넣지 않습니다.'],
  antigravity: [
    'Antigravity는 대화를 닫거나 요약한 것을 알려 주지 않습니다. 답을 마친 뒤에는 입력 대기로 남습니다.',
    'Antigravity는 훅이 끝나기를 기다립니다. 도구를 쓸 때마다 0.1초쯤, Mandu가 답하지 않으면 1분에 한 번 2.5초까지 늦어질 수 있습니다.',
  ],
};
const DONE: Record<AiTool, readonly string[]> = {
  claude: ['적용했습니다. 새로 여는 Claude Code 대화부터 기록합니다.'],
  codex: ['파일에 적었습니다. 아직 켜지지 않았습니다.', '할 일: codex를 열면 나오는 훅 확인 화면이나 /hooks에서 mandu.mjs hook으로 된 훅을 읽어 보고 신뢰를 선택하세요. 그 뒤 새로 여는 대화부터 기록합니다.'],
  antigravity: ['적용했습니다. 새로 여는 Antigravity 대화부터 기록합니다.'],
};

/** Codex의 config.toml에서 훅에 영향을 주는 것만 본다. 내용은 화면에 싣지 않는다. */
async function codexWarnings(env: Record<string, string | undefined>): Promise<string[]> {
  const text = await readFile(join(codexHome(env), 'config.toml'), 'utf8').catch(() => '');
  return [
    ...(/^\s*\[\[?hooks\.(?!state\b)/m.test(text) ? ['참고: config.toml에도 훅이 있습니다. 둘 다 실행되며 Codex가 시작할 때 한곳에 모으라고 알릴 수 있습니다.'] : []),
    ...(/^\s*(?:codex_)?hooks\s*=\s*false\b/m.test(text) ? ['참고: config.toml에서 훅 기능이 꺼져 있습니다(hooks = false). 켜기 전에는 기록되지 않습니다.'] : []),
  ];
}

export async function runHooks(args: readonly string[], env: Record<string, string | undefined>, io: Io = terminal): Promise<void> {
  const [action, ...rest] = args;
  const flags = new Set<string>(rest.filter((item) => item === '--yes' || item === '--print'));
  const { tool = 'claude', rest: options } = takeTool(rest.filter((item) => !flags.has(item)));
  if ((action !== 'install' && action !== 'remove') || (action === 'remove' && (options.length > 0 || flags.has('--print')))) throw new ConfigError('받지 않는 인수가 있습니다.');
  const path = settingsPath(env, undefined, tool);
  if (action === 'remove') {
    const loaded = await load(path);
    const { settings, removed } = withoutOurs(loaded.settings, tool);
    if (removed === 0) return io.print(`Mandu 훅이 없습니다. 바꾼 것이 없습니다: ${path}`);
    io.print(`바꿀 파일: ${path}`);
    io.print(`Mandu 훅 ${removed}개를 뺍니다. 다른 설정과 훅은 그대로 둡니다.`);
    if (!(await confirmed(io, flags.has('--yes')))) return;
    const backup = await save(loaded, render(settings, loaded.text), io.now());
    io.print('뺐습니다.');
    if (tool === 'codex') io.print('Mandu 훅의 뒤에 다른 훅이 있었으면 순서가 당겨져 Codex가 그 훅의 신뢰를 다시 물을 수 있습니다.');
    if (backup !== null) io.print(`원본: ${backup}`);
    return;
  }

  const config = parseStatusArgs(options, env, undefined, tool);
  const shared = await sharedTokenFile(tool, config, options, env);
  // 토큰 파일이 없거나 형식이 다르면 훅이 조용히 아무 일도 하지 않는다. 설치할 때 알린다. 읽은 값은 버린다.
  await readToken(config.tokenFile);
  const entries = hookEntries(config, process.execPath, scriptPath(), tool);
  const shown = JSON.stringify(withHooks({}, entries, tool), null, 2);
  if (flags.has('--print')) return io.print(shown);
  const loaded = await load(path);
  const next = withHooks(loaded.settings, entries, tool);
  if (sameHooks(loaded.settings, entries, tool)) return io.print(`이미 설치돼 있습니다. 바꾼 것이 없습니다: ${path}`);
  const replaced = withoutOurs(loaded.settings, tool).removed;
  if (shared !== null) io.print(shared);
  io.print(`바꿀 파일: ${path}${loaded.text === null ? ' (새로 만듭니다)' : ''}`);
  if (replaced > 0) io.print(`앞서 더한 Mandu 훅 ${replaced}개를 아래 내용으로 바꿉니다.`);
  io.print('더할 내용(다른 설정과 훅은 그대로 둡니다):');
  io.print(shown);
  io.print('Mandu로 보내는 것: 업무, 대화를 구분하는 값(원래 번호를 알 수 없음), 도구 종류, 신호 종류와 시각. 대화, 명령, 코드, 파일 이름, 폴더는 보내지 않습니다.');
  io.print('새 대화를 열 때마다 이 AI 팀원의 진행 중 업무를 Mandu에 물어봅니다. 업무에 이어진 적이 없는 대화는 구분하는 값을 보내지 않습니다.');
  for (const note of [...NOTES[tool], ...(tool === 'codex' ? await codexWarnings(env) : [])]) io.print(note);
  if (!(await confirmed(io, flags.has('--yes')))) return;
  const backup = await save(loaded, render(next, loaded.text), io.now());
  for (const line of DONE[tool]) io.print(line);
  if (backup !== null) io.print(`원본: ${backup}`);
  io.print(`되돌리기: ${shellQuote(process.execPath)} ${shellQuote(scriptPath())} hooks remove${toolOption(tool)}`);
}
