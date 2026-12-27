import { writeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseOrigin, readToken } from './config.js';
import { acquireLock, type HookState, readState, releaseLock, sessionKeyOf, stateDir, sweep, writeState } from './hook-state.js';

/* `mandu hook <이벤트>`: AI 도구(Claude Code)가 정해진 때에 부른다. 사람이 직접 부르는 명령이 아니다.
     session-start   진행 중인 내 업무와 진행 상황을 대화에 전달한다
     post-tool-use   자기 업무에 쓰기를 했으면 대화와 업무를 잇고, 이어진 대화의 활동을 5분에 한 번 알린다
     stop            입력을 기다린다고 알리고, 때가 됐으면 진행 상황을 적어 달라고 한 번 청한다
     session-end     대화가 끝났다고 알린다
   - 사용자의 작업을 막지 않는다. 무엇이 잘못돼도 조용히 0으로 끝나고, 정한 시간이 지나면 하던 일을 버리고 끝난다.
   - 훅의 입력에는 대화, 명령, 도구의 입력과 출력, 파일 이름, 폴더가 들어 있다. 여기서 쓰는 것은 session_id, tool_name, stop_hook_active와
     mandu 도구의 task_id뿐이고, 서버로 보내는 칸은 signalBody 한 곳에서만 만든다.
   - 입력의 값은 권한의 근거가 아니다. 이을 수 있는 업무인지는 서버가 토큰의 계정으로 다시 판단한다. */

export const HOOK_EVENTS = ['session-start', 'post-tool-use', 'stop', 'session-end'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export const TOOL_KIND = 'claude-code';

/** 활동 신호의 간격. */
export const ACTIVITY_GAP_MS = 5 * 60_000;
/** 신호를 보내지 못했을 때 다시 보내기까지의 간격. 서버가 멈춰도 도구를 쓸 때마다 기다리는 프로세스가 쌓이지 않는다. */
const RETRY_GAP_MS = 60_000;
/** 진행 상황을 다시 청하기까지의 간격. */
export const ASK_GAP_MS = 30 * 60_000;

/** 프로세스가 시작한 때부터 재는 한도와 요청 하나의 한도(ms). 종료 훅은 도구가 1.5초 안에 끊는다. */
const LIMITS: Record<HookEvent, { total: number; request: number; lock: number }> = {
  'session-start': { total: 4000, request: 3000, lock: 0 },
  'post-tool-use': { total: 5000, request: 3000, lock: 1500 },
  stop: { total: 4500, request: 2000, lock: 1500 },
  'session-end': { total: 1200, request: 800, lock: 300 },
};

/** 자기 업무에 쓰는 도구. 이 도구를 쓴 대화만 그 업무에 잇는다. 조회, 새 업무 등록, 남의 업무에 하는 일(리뷰, 수정 요청)은 넣지 않는다. */
export const LINKING_TOOLS: ReadonlySet<string> = new Set([
  'mandu_start_task',
  'mandu_update_task',
  'mandu_report_progress',
  'mandu_record_progress',
  'mandu_attach_image',
  'mandu_advance_task',
  'mandu_request_decision',
  'mandu_record_decision',
]);
const PROGRESS_TOOL = 'mandu_record_progress';
const MCP_TOOL = /^mcp__[A-Za-z0-9_-]+?__(mandu_[a-z_]+)$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface HookInput {
  sessionId: string;
  /** mandu 도구를 불렀으면 그 이름. */
  tool: string | null;
  /** 이을 업무. 자기 업무에 쓰는 도구를 불렀을 때만 있다. */
  taskId: string | null;
  stopHookActive: boolean;
}

/** 훅의 입력에서 쓰는 값만 꺼낸다. 나머지는 버린다. 쓸 수 없는 입력이면 null. */
export function parseInput(raw: string): HookInput | null {
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof input !== 'object' || input === null) return null;
  const sessionId = input.session_id;
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 200) return null;
  const tool = typeof input.tool_name === 'string' ? (MCP_TOOL.exec(input.tool_name)?.[1] ?? null) : null;
  const taskId = tool !== null && LINKING_TOOLS.has(tool) ? (input.tool_input as { task_id?: unknown } | null | undefined)?.task_id : undefined;
  return { sessionId, tool, taskId: typeof taskId === 'string' && UUID.test(taskId) ? taskId : null, stopHookActive: input.stop_hook_active === true };
}

export type Signal = { kind: 'link'; taskId: string } | { kind: 'activity' | 'stop' | 'end' };

/** 서버로 보내는 본문의 전부. 칸을 더하면 시험의 허용 목록과 docs/08의 표를 함께 고친다. */
export function signalBody(session: string, signal: Signal, at: number): Record<string, string> {
  return { session, tool: TOOL_KIND, signal: signal.kind, at: new Date(at).toISOString(), ...(signal.kind === 'link' ? { taskId: signal.taskId } : {}) };
}

export interface HookConfig {
  origin: string;
  tokenFile: string;
}

export interface HookDeps {
  config: HookConfig;
  dir: string;
  /** 이 훅이 시작한 때(ms). 신호의 시각이다. */
  startedAt: number;
  now: () => number;
  fetch: typeof fetch;
  readToken: (file: string) => Promise<string>;
}

/** 보낸 결과. refused는 서버가 받지 않기로 한 것(권한, 형식)이고, 닿지 못했거나 일시적인 실패는 null이다. */
type Sent = { linked: boolean; progressDue: boolean } | 'refused' | null;

/** 요청 하나. 다시 보내지 않는다. 다른 주소로 넘기는 응답을 따라가지 않는다. */
async function call(deps: HookDeps, path: string, timeoutMs: number, body?: Record<string, string>): Promise<{ status: number; body: unknown } | null> {
  try {
    const response = await deps.fetch(new URL(path, deps.config.origin), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), authorization: `Bearer ${await deps.readToken(deps.config.tokenFile)}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  } catch {
    return null;
  }
}

async function send(deps: HookDeps, event: HookEvent, session: string, signal: Signal): Promise<Sent> {
  const answer = await call(deps, '/worker/v1/agent-signals', LIMITS[event].request, signalBody(session, signal, deps.startedAt));
  if (answer === null || answer.status === 429 || answer.status >= 500) return null;
  if (answer.status !== 200) return 'refused';
  const result = answer.body as { linked?: unknown; progressDue?: unknown } | null;
  return { linked: result?.linked === true, progressDue: result?.progressDue === true };
}

/** 이어진 대화의 신호. 앞의 연결 신호를 보내지 못했으면 연결을 먼저 다시 보낸다. */
async function sendLinked(deps: HookDeps, event: HookEvent, session: string, state: HookState, signal: Signal): Promise<Sent> {
  if (state.pending && state.task !== null && signal.kind !== 'link') {
    // 같은 시각의 두 신호는 뒤의 것이 늦은 것으로 버려지므로, 연결을 1ms 앞선 것으로 보낸다.
    const linked = await send({ ...deps, startedAt: deps.startedAt - 1 }, event, session, { kind: 'link', taskId: state.task });
    if (linked === null || linked === 'refused' || signal.kind === 'activity') return linked;
  }
  return send(deps, event, session, signal);
}

async function postToolUse(deps: HookDeps, input: HookInput): Promise<void> {
  const session = sessionKeyOf(deps.dir, deps.config.origin, input.sessionId);
  const { taskId } = input;
  const due = (state: HookState) => state.state !== 'working' || deps.now() >= state.nextSendAt;
  const seen = readState(deps.dir, session);
  // 이어지지 않은 대화는 아무것도 보내지 않는다. 이어진 대화도 대부분 여기서 끝난다. 파일 하나를 읽을 뿐이다.
  if (taskId === null && (seen === null || seen.task === null || (!due(seen) && seen.worked))) return;
  // 다른 훅이 보내는 중이면 활동은 그 훅에 맡긴다. 연결과, 도구를 썼다는 첫 표시는 기다렸다가 남긴다.
  if (!(await acquireLock(deps.dir, session, taskId === null && seen!.worked ? 0 : LIMITS['post-tool-use'].lock))) return;

  const before = readState(deps.dir, session);
  if (taskId === null && (before === null || before.task === null)) return;
  // 이 훅보다 나중에 시작한 훅이 먼저 끝났다. 멈추거나 끝난 상태를 되돌리지 않는다.
  if (before !== null && deps.startedAt < before.at) return;
  const sending = taskId !== null || due(before!);
  const state: HookState = {
    task: taskId ?? before!.task,
    state: 'working',
    at: deps.startedAt,
    // 보내기 전에 자리를 맡는다. 보내지 못하면 1분 뒤에 다시 보낸다.
    nextSendAt: sending ? deps.now() + RETRY_GAP_MS : before!.nextSendAt,
    worked: input.tool !== PROGRESS_TOOL,
    askedAt: before?.askedAt ?? 0,
    pending: taskId !== null || before!.pending,
  };
  writeState(deps.dir, session, state);
  if (!sending) return;

  const sent = await sendLinked(deps, 'post-tool-use', session, state, taskId === null ? { kind: 'activity' } : { kind: 'link', taskId });
  if (sent === null) return;
  if (sent === 'refused') {
    // 이을 수 없는 업무다. 앞서 이어져 있던 업무가 있으면 그대로 둔다.
    const kept = taskId !== null && before !== null && !before.pending ? before.task : null;
    writeState(deps.dir, session, { ...state, task: kept, pending: false });
    return;
  }
  writeState(deps.dir, session, { ...state, task: sent.linked ? state.task : null, nextSendAt: deps.now() + ACTIVITY_GAP_MS, pending: false });
}

/** 진행 상황을 청하는 글. 업무의 글을 싣지 않고 식별자만 적는다. */
export const askText = (taskId: string): string =>
  `Mandu 업무(task_id=${taskId})의 진행 상황을 기록한 지 30분이 지났습니다. 새로 기록할 것이 있으면 mandu_record_progress로 완료한 작업, 남은 작업, 다음 작업을 남기고 끝내세요. 기록할 것이 없으면 그대로 끝내도 됩니다. 사용자에게 한 질문은 이미 전달됐으므로 되풀이하지 않습니다.`;

async function stop(deps: HookDeps, input: HookInput): Promise<string | null> {
  const session = sessionKeyOf(deps.dir, deps.config.origin, input.sessionId);
  // 연결 신호를 보내는 훅은 보내기 전에 상태 파일부터 쓴다. 파일이 없으면 이어진 적이 없는 대화다. 보내는 중이면 끝나기를 기다린 뒤 다시 읽는다.
  if (readState(deps.dir, session) === null) return null;
  if (!(await acquireLock(deps.dir, session, LIMITS.stop.lock))) return null;
  const before = readState(deps.dir, session);
  if (before === null || before.task === null || deps.startedAt < before.at) return null;
  const state: HookState = { ...before, state: 'waiting', at: deps.startedAt };
  writeState(deps.dir, session, state);

  const sent = await sendLinked(deps, 'stop', session, before, { kind: 'stop' });
  // 보내지 못했으면 기다림으로 둔 상태만 남긴다. 다음 활동이 바로 신호를 보낸다.
  if (sent === null) return null;
  if (sent === 'refused' || !sent.linked) {
    writeState(deps.dir, session, { ...state, task: null, pending: false });
    return null;
  }
  const ask = !input.stopHookActive && sent.progressDue && before.worked && deps.now() - before.askedAt >= ASK_GAP_MS;
  writeState(deps.dir, session, { ...state, pending: false, askedAt: ask ? deps.now() : before.askedAt });
  return ask ? JSON.stringify({ decision: 'block', reason: askText(before.task) }) : null;
}

async function sessionEnd(deps: HookDeps, input: HookInput): Promise<void> {
  const session = sessionKeyOf(deps.dir, deps.config.origin, input.sessionId);
  if (readState(deps.dir, session) === null) return;
  // 잠금을 얻지 못해도 끝났다는 신호는 보낸다. 시각이 가장 늦으므로 서버가 앞뒤를 가린다.
  const locked = await acquireLock(deps.dir, session, LIMITS['session-end'].lock);
  const before = readState(deps.dir, session);
  if (before === null || before.task === null) return;
  // 업무는 남겨 둔다. 이 대화를 다시 열면 첫 활동이 신호를 보내고, 서버가 이어받을지 판단한다.
  if (locked) writeState(deps.dir, session, { ...before, state: 'ended', at: Math.max(before.at, deps.startedAt) });
  await sendLinked(deps, 'session-end', session, before, { kind: 'end' });
}

async function sessionStart(deps: HookDeps, input: HookInput): Promise<string | null> {
  const session = sessionKeyOf(deps.dir, deps.config.origin, input.sessionId);
  const answer = await call(deps, `/worker/v1/active-work?session=${session}`, LIMITS['session-start'].request);
  try {
    sweep(deps.dir);
  } catch {
    // 정리는 다음에 한다.
  }
  if (answer === null || answer.status !== 200) return null;
  const { briefing } = await import('./briefing.js');
  const text = briefing(answer.body, new Date(deps.now()));
  return text === null ? null : JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } });
}

/** 훅 하나를 처리하고 표준 출력에 쓸 글을 돌려준다. 쓸 것이 없으면 null. */
export async function handleHook(event: HookEvent, raw: string, deps: HookDeps): Promise<string | null> {
  const input = parseInput(raw);
  if (input === null) return null;
  try {
    if (event === 'session-start') return await sessionStart(deps, input);
    if (event === 'stop') return await stop(deps, input);
    await (event === 'post-tool-use' ? postToolUse(deps, input) : sessionEnd(deps, input));
    return null;
  } finally {
    releaseLock();
  }
}

/** `mandu hook`의 인수. 틀렸으면 null(훅은 오류를 내지 않는다). 주지 않은 값은 mandu mcp와 같은 환경 변수에서 읽는다. */
export function parseHookArgs(args: readonly string[], env: Record<string, string | undefined>): { event: HookEvent; config: HookConfig } | null {
  const event = HOOK_EVENTS.find((item) => item === args[0]);
  if (event === undefined) return null;
  let url = env.MANDU_URL;
  let tokenFile = env.MANDU_TOKEN_FILE;
  for (let index = 1; index < args.length; index += 2) {
    const value = args[index + 1];
    if (value === undefined) return null;
    if (args[index] === '--url') url = value;
    else if (args[index] === '--token-file') tokenFile = value;
    else return null;
  }
  try {
    const origin = parseOrigin(url);
    return tokenFile !== undefined && isAbsolute(tokenFile) ? { event, config: { origin, tokenFile } } : null;
  } catch {
    return null;
  }
}

/** 표준 입력을 끝까지 읽는다. 도구의 출력이 클 수 있어 상한을 넉넉히 두고, 넘으면 포기한다. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024 * 1024) return '';
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 훅으로 불린 프로세스의 전부. 언제나 0으로 끝난다. */
export async function runHook(args: readonly string[], env: Record<string, string | undefined>): Promise<never> {
  const quit = (): never => {
    releaseLock();
    process.exit(0);
  };
  process.on('uncaughtException', quit);
  process.on('unhandledRejection', quit);
  const parsed = parseHookArgs(args, env);
  if (parsed === null || process.stdin.isTTY === true) return quit();
  setTimeout(quit, Math.max(0, LIMITS[parsed.event].total - process.uptime() * 1000));
  try {
    const output = await handleHook(parsed.event, await readStdin(), {
      config: parsed.config,
      dir: stateDir(env),
      startedAt: Math.round(Date.now() - process.uptime() * 1000),
      now: Date.now,
      fetch,
      readToken,
    });
    if (output !== null) writeSync(1, output);
  } catch {
    // 실패는 조용히 넘긴다. 사용자의 작업이 먼저다.
  }
  return quit();
}
