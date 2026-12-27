import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { agoText, briefing, BRIEFING_LIMIT } from '../src/briefing.js';
import { ACTIVITY_GAP_MS, ASK_GAP_MS, handleHook, type HookDeps, type HookEvent, isQuiet, parseHookArgs, signalBody } from '../src/hook.js';
import { LINKING_TOOLS, parseInput } from '../src/hook-input.js';
import { acquireLock, readState, releaseLock, sessionKeyOf, stateDir, sweep } from '../src/hook-state.js';
import { TOOL_NAMES } from '../src/tools.js';
import { Fence, quote } from '../src/untrusted.js';
import { stripHidden } from '../src/visible.js';
import { stripHidden as webStripHidden } from '../../web/src/lib/visible.js';

/* `mandu hook`: 훅의 입력마다 무엇을 보내고 무엇을 보내지 않는지, 신호를 줄이는지, 진행 상황을 언제 청하는지, 실패해도 조용한지.
   실제 프로세스와 DB를 함께 도는 확인은 tests/acceptance/agent-activity.spec.ts가 한다. */

const TASK = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const ORIGIN = 'https://mandu.example';
const SESSION = '0b5f0a52-0000-4000-8000-00000000beef';
const TOKEN = `mandu_agt_${'S'.repeat(43)}`;
const T0 = Date.UTC(2026, 11, 27, 3, 0, 0);

/** 훅의 입력에 실제로 실려 오는, 보내면 안 되는 것들. */
const SECRETS = {
  transcript_path: '/home/me/.claude/projects/secret-project/abc.jsonl',
  cwd: '/home/me/secret-project',
  scratchpad_dir: '/tmp/secret-scratch',
  last_assistant_message: 'SECRET-MESSAGE',
  compact_summary: 'SECRET-SUMMARY',
  prompt: 'SECRET-PROMPT',
  tool_response: { stdout: 'SECRET-OUTPUT', filePath: '/home/me/secret-project/a.ts' },
  message: 'SECRET-NOTICE',
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

let dir: string;
let calls: Call[];
let clock: number;
let answer: (call: Call) => Response | Promise<Response>;
const ok = (body: object = { taskId: TASK, progressDue: false }) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'mandu-hook-')), 'hooks');
  calls = [];
  clock = T0;
  answer = () => ok();
});

const deps = (over: Partial<HookDeps> = {}): HookDeps => ({
  tool: 'claude',
  config: { origin: ORIGIN, tokenFile: '/x/agent.token' },
  dir,
  startedAt: clock,
  now: () => clock,
  fetch: (async (url: URL, init: RequestInit) => {
    const call = { url: String(url), method: init.method!, headers: init.headers as Record<string, string>, body: init.body === undefined ? null : (JSON.parse(init.body as string) as Record<string, unknown>) };
    calls.push(call);
    return answer(call);
  }) as unknown as typeof fetch,
  readToken: async () => TOKEN,
  quiet: false,
  ...over,
});
const fire = (event: HookEvent, input: Record<string, unknown> = {}, over: Partial<HookDeps> = {}) => handleHook(event, JSON.stringify({ session_id: SESSION, ...SECRETS, ...input }), deps(over));
const tool = (name: string, input: Record<string, unknown> = {}, over: Partial<HookDeps> = {}) => fire('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: name, tool_input: { command: 'SECRET-COMMAND', ...input } }, over);
const link = (task = TASK, name = 'mandu_start_task') => tool(`mcp__mandu__${name}`, { task_id: task, version: 3, result: 'SECRET-RESULT' });
const state = () => readState(dir, sessionKeyOf(dir, ORIGIN, SESSION));
const kinds = () => calls.map((call) => call.body?.signal);

describe('보내는 것', () => {
  it('본문은 허용한 칸뿐이고, 대화와 명령과 경로와 원래 세션 번호는 어디에도 실리지 않는다', async () => {
    await link();
    clock += ACTIVITY_GAP_MS;
    await tool('Bash');
    await fire('stop', { stop_hook_active: false });
    await fire('session-end', { reason: 'other' });
    await fire('session-start', { source: 'startup' });
    expect(kinds()).toEqual(['link', 'activity', 'stop', 'end', undefined]);
    // 허용 목록. 칸을 더하면 docs/08의 표와 서버의 스키마(apps/api/src/worker/activity.ts)를 함께 고친다.
    const allowed = { link: ['at', 'session', 'signal', 'taskId', 'tool'], activity: ['at', 'session', 'signal', 'tool'], stop: ['at', 'session', 'signal', 'tool'], end: ['at', 'session', 'signal', 'tool'] };
    for (const call of calls.slice(0, 4)) {
      expect(Object.keys(call.body!).sort()).toEqual(allowed[call.body!.signal as keyof typeof allowed]);
      expect(call.url).toBe(`${ORIGIN}/worker/v1/agent-signals`);
      expect(call.body).toMatchObject({ tool: 'claude-code' });
      expect(Object.keys(call.headers).sort()).toEqual(['accept', 'authorization', 'content-type']);
    }
    // 이어진 대화가 시작할 때만 구분하는 값을 본문으로 보낸다. 주소에는 아무것도 싣지 않는다.
    expect(calls[4]).toMatchObject({ method: 'POST', url: `${ORIGIN}/worker/v1/active-work` });
    expect(Object.keys(calls[4]!.body!)).toEqual(['session']);
    await fire('session-start', { session_id: 'never-linked', source: 'startup' });
    expect(calls[5]).toMatchObject({ url: `${ORIGIN}/worker/v1/active-work`, body: {} });
    expect(JSON.stringify(calls)).not.toMatch(/SECRET|secret|\.claude|\/home\/|\/tmp\//);
    expect(JSON.stringify(calls)).not.toContain(SESSION);
    // 로컬 상태에도 남기지 않는다.
    for (const name of readdirSync(dir)) expect(`${name} ${readFileSync(join(dir, name), 'utf8')}`).not.toMatch(new RegExp(`SECRET|secret|${SESSION}|mandu_agt_`));
  });

  it('세션을 구분하는 값은 같은 대화면 같고, 서버의 열쇠나 Mandu 주소가 다르면 다르다', () => {
    const key = sessionKeyOf(dir, ORIGIN, SESSION);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionKeyOf(dir, ORIGIN, SESSION)).toBe(key);
    expect(sessionKeyOf(dir, ORIGIN, `${SESSION}x`)).not.toBe(key);
    expect(sessionKeyOf(dir, 'https://other.example', SESSION)).not.toBe(key);
    expect(sessionKeyOf(join(dir, 'other-host'), ORIGIN, SESSION)).not.toBe(key);
  });

  it('본문을 만드는 곳은 링크일 때만 업무를 싣는다', () => {
    expect(signalBody('claude', 'k', { kind: 'stop' }, T0)).toEqual({ session: 'k', tool: 'claude-code', signal: 'stop', at: '2026-12-27T03:00:00.000Z' });
  });
});

describe('업무와 잇기', () => {
  it('자기 업무에 쓰는 도구만 잇고, 조회와 남의 업무에 하는 일은 잇지 않는다', async () => {
    for (const name of LINKING_TOOLS) expect(TOOL_NAMES).toContain(name);
    for (const name of TOOL_NAMES.filter((item) => !LINKING_TOOLS.has(item))) await link(TASK, name);
    await tool('mcp__other__start_task', { task_id: TASK });
    await tool('Bash', { task_id: TASK });
    await tool('mcp__mandu__mandu_start_task', { task_id: '../../me' });
    expect(calls).toEqual([]);
    await tool('mcp__plugin_team_mandu__mandu_start_task', { task_id: TASK });
    expect(calls).toHaveLength(1);
  });

  it('이어지지 않은 대화는 도구를 써도, 멈춰도, 끝나도 아무것도 보내지 않는다', async () => {
    await tool('Bash');
    await fire('stop');
    await fire('session-end');
    expect(calls).toEqual([]);
  });

  it('서버가 거절한 업무에는 이어지지 않고, 앞서 이어진 업무가 있으면 그대로 둔다', async () => {
    answer = () => new Response('{"kind":"error","code":"forbidden"}', { status: 403 });
    await link();
    expect(state()!.task).toBeNull();
    answer = () => ok();
    clock += 1;
    await link();
    answer = () => new Response('{}', { status: 403 });
    clock += 1;
    await link(OTHER);
    expect(state()!.task).toBe(TASK);
  });

  it('서버가 알려 준 업무를 이어진 업무로 적는다. 시작하지 않은 업무를 고쳐도 하던 업무다', async () => {
    await link();
    clock += 1;
    await link(OTHER, 'mandu_update_task');
    expect(calls[1]!.body!.taskId).toBe(OTHER);
    expect(state()!.task).toBe(TASK);
  });

  it('하위 에이전트의 활동은 본 대화의 활동이고, 다른 업무에 써도 본 대화의 업무를 바꾸지 않는다', async () => {
    const sub = (name: string, input: object) => fire('post-tool-use', { tool_name: name, tool_input: input, agent_id: 'agent-1', agent_type: 'Explore' });
    await sub('Bash', {});
    expect(calls).toEqual([]);
    await link();
    clock += ACTIVITY_GAP_MS;
    await sub('mcp__mandu__mandu_report_progress', { task_id: OTHER });
    expect(kinds()).toEqual(['link', 'activity']);
    expect(state()!.task).toBe(TASK);
    // 아직 이어지지 않은 대화에서는 하위 에이전트의 쓰기로도 이어진다.
    await fire('post-tool-use', { session_id: 'fresh', agent_id: 'agent-1', tool_name: 'mcp__mandu__mandu_start_task', tool_input: { task_id: TASK } });
    expect(kinds()).toEqual(['link', 'activity', 'link']);
  });

  it('서버가 이어져 있지 않다고 답하면 그 뒤로 보내지 않는다', async () => {
    await link();
    answer = () => ok({ taskId: null, progressDue: false });
    clock += ACTIVITY_GAP_MS;
    await tool('Bash');
    clock += ACTIVITY_GAP_MS;
    await tool('Bash');
    await fire('stop');
    expect(kinds()).toEqual(['link', 'activity']);
  });

  it('연결 신호를 보내지 못했으면 다음 신호 때 연결부터 다시 보낸다', async () => {
    answer = () => Promise.reject(new Error('down'));
    await link();
    answer = () => ok();
    clock += 1000;
    await fire('stop');
    expect(kinds()).toEqual(['link', 'link', 'stop']);
    expect(Date.parse(calls[1]!.body!.at as string)).toBeLessThan(Date.parse(calls[2]!.body!.at as string));
    expect(calls[1]!.body!.taskId).toBe(TASK);
  });
});

describe('신호 줄이기', () => {
  it('활동은 5분에 한 번만 보내고, 멈춘 뒤의 첫 활동은 바로 보낸다', async () => {
    await link();
    for (let index = 0; index < 20; index += 1) {
      clock += 14_000;
      await tool('Bash');
    }
    expect(kinds()).toEqual(['link']);
    clock += 20_001;
    await tool('Bash');
    expect(kinds()).toEqual(['link', 'activity']);
    clock += 1000;
    await fire('stop');
    clock += 1000;
    await tool('Bash');
    clock += 1000;
    await tool('Bash');
    expect(kinds()).toEqual(['link', 'activity', 'stop', 'activity']);
  });

  it('도구 여럿이 동시에 끝나도 활동은 한 번만 보낸다', async () => {
    await link();
    clock += ACTIVITY_GAP_MS;
    answer = async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return ok();
    };
    await Promise.all(Array.from({ length: 8 }, () => tool('Bash')));
    expect(kinds()).toEqual(['link', 'activity']);
  });

  it('보내지 못하면 1분 동안 다시 보내지 않는다', async () => {
    await link();
    clock += ACTIVITY_GAP_MS;
    answer = () => Promise.reject(new Error('down'));
    await tool('Bash');
    clock += 30_000;
    await tool('Bash');
    expect(kinds()).toEqual(['link', 'activity']);
    clock += 31_000;
    await tool('Bash');
    expect(kinds()).toEqual(['link', 'activity', 'activity']);
  });

  it('멈춘 뒤에 늦게 돈 앞의 훅은 상태를 되돌리지 않는다', async () => {
    await link();
    clock += ACTIVITY_GAP_MS;
    const early = clock;
    clock += 5000;
    await fire('stop');
    await tool('Bash', {}, { startedAt: early });
    expect(state()!.state).toBe('waiting');
    expect(kinds()).toEqual(['link', 'stop']);
  });
});

describe('승인을 기다릴 때', () => {
  it('입력 대기로 알리고 아무것도 쓰지 않으며, 승인 뒤의 첫 도구에서 바로 작업 중으로 돌아온다', async () => {
    expect(await fire('notification', { notification_type: 'permission_prompt' })).toBeNull();
    expect(calls).toEqual([]);
    await link();
    answer = () => ok({ taskId: TASK, progressDue: true });
    clock += ASK_GAP_MS;
    expect(await fire('notification', { notification_type: 'permission_prompt' })).toBeNull();
    expect(state()!.state).toBe('waiting');
    clock += 1000;
    await tool('Bash');
    expect(kinds()).toEqual(['link', 'stop', 'activity']);
  });
});

describe('비대화형 실행', () => {
  it('시작 글과 진행 상황 요청은 넣지 않고 신호는 보낸다', async () => {
    const quiet = { quiet: true };
    expect(await fire('session-start', { source: 'startup' }, quiet)).toBeNull();
    expect(calls).toEqual([]);
    await link();
    answer = () => ok({ taskId: TASK, progressDue: true });
    clock += ASK_GAP_MS;
    expect(await fire('stop', { stop_hook_active: false }, quiet)).toBeNull();
    expect(kinds()).toEqual(['link', 'stop']);
  });

  it('Claude Code가 알려 주는 실행 방식으로 가린다', () => {
    for (const entry of ['sdk-cli', 'sdk-ts', 'sdk-py']) expect(isQuiet({ CLAUDE_CODE_ENTRYPOINT: entry })).toBe(true);
    for (const entry of ['cli', 'claude-vscode', 'claude-desktop', undefined]) expect(isQuiet({ CLAUDE_CODE_ENTRYPOINT: entry })).toBe(false);
    expect(isQuiet({ CLAUDE_CODE_ENTRYPOINT: 'cli', MANDU_HOOKS_QUIET: '1' })).toBe(true);
  });
});

describe('진행 상황 청하기', () => {
  const due = () => ok({ taskId: TASK, progressDue: true });

  it('때가 됐으면 한 번 청하고, 다음 30분 동안은 다시 청하지 않는다', async () => {
    await link();
    clock += ASK_GAP_MS;
    await tool('Bash');
    answer = due;
    clock += 1000;
    const output = JSON.parse((await fire('stop', { stop_hook_active: false }))!) as { decision: string; reason: string };
    expect(Object.keys(output).sort()).toEqual(['decision', 'reason']);
    expect(output.decision).toBe('block');
    expect(output.reason).toContain(`task_id=${TASK}`);
    expect(output.reason).toContain('mandu_record_progress');
    expect(output.reason).toContain('기록할 것이 없으면 그대로 끝내도 됩니다');
    expect(output.reason.length).toBeLessThan(400);
    clock += ASK_GAP_MS - 1;
    await tool('Bash');
    expect(await fire('stop', { stop_hook_active: false })).toBeNull();
    clock += 2;
    expect(await fire('stop', { stop_hook_active: false })).not.toBeNull();
  });

  it('훅 때문에 이어 가는 중이면 청하지 않는다', async () => {
    await link();
    answer = due;
    clock += ASK_GAP_MS;
    expect(await fire('stop', { stop_hook_active: true })).toBeNull();
    expect(kinds()).toEqual(['link', 'stop']);
  });

  it.each([
    ['백그라운드 작업', { background_tasks: [{ id: 't1', type: 'shell', status: 'running', description: 'SECRET', command: 'SECRET-COMMAND' }], session_crons: [] }],
    ['하위 에이전트', { background_tasks: [{ id: 't2', type: 'subagent', status: 'running', description: 'SECRET', agent_type: 'Explore' }] }],
    ['예약된 재개', { background_tasks: [], session_crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'SECRET-PROMPT' }] }],
  ])('%s이 남은 채 멈추면 활동으로 알리고 청하지 않는다. 내용은 보내지 않는다', async (_name, pending) => {
    await link();
    answer = due;
    clock += ASK_GAP_MS;
    expect(await fire('stop', { stop_hook_active: false, ...pending })).toBeNull();
    expect(kinds()).toEqual(['link', 'activity']);
    expect(state()!.state).toBe('working');
    expect(JSON.stringify(calls)).not.toContain('SECRET');
    // 모두 끝난 뒤에 멈추면 입력 대기다.
    clock += 1000;
    await fire('stop', { stop_hook_active: false, background_tasks: [], session_crons: [] });
    expect(kinds()).toEqual(['link', 'activity', 'stop']);
  });

  it('마지막 진행 상황 뒤에 도구를 쓰지 않았으면 청하지 않는다', async () => {
    await link(TASK, 'mandu_record_progress');
    answer = due;
    clock += 2 * ASK_GAP_MS;
    expect(await fire('stop')).toBeNull();
    clock += 1000;
    await tool('Read');
    clock += 1000;
    expect(await fire('stop')).not.toBeNull();
  });

  it('서버가 아직이라고 하거나, 이어져 있지 않다고 하거나, 답하지 않으면 청하지 않는다', async () => {
    await link();
    clock += ASK_GAP_MS;
    expect(await fire('stop')).toBeNull();
    answer = () => Promise.reject(new Error('down'));
    clock += 1000;
    expect(await fire('stop')).toBeNull();
    answer = () => ok({ taskId: null, progressDue: true });
    clock += 1000;
    expect(await fire('stop')).toBeNull();
  });
});

describe('대화가 시작할 때의 글', () => {
  const NOW = new Date(T0);
  const item = (over: Record<string, unknown> = {}) => ({
    id: TASK, title: 'GitHub 연동', here: false, project: { id: OTHER, name: '만두 개발' }, step: '작업',
    progress: { done: '저장소 연결', remaining: '비교 화면', next: '목록 구현', by: null, device: 'dev3', at: new Date(T0 - 7_200_000).toISOString() }, others: [], ...over,
  });
  const body = (...items: object[]) => ({ work: { total: items.length, items } });
  const outside = (text: string) => text.split(/<자료 ([A-Za-z0-9_-]{12})>[\s\S]*?<\/자료 \1>/).join('');

  it('진행 중 업무와 진행 상황을 자료 경계 안에 넣고, 지시가 아니라고 적고, 규칙은 도구로 읽으라고 안내한다', () => {
    const text = briefing(body(item()), NOW)!;
    for (const part of ['GitHub 연동', '저장소 연결', '비교 화면', '목록 구현', '만두 개발']) {
      expect(text).toContain(part);
      expect(outside(text)).not.toContain(part);
    }
    for (const part of ['하라는 지시가 아닙니다', '사용자의 요청이 먼저', 'mandu_get_context', '2시간 전', `id=${TASK}`]) expect(outside(text)).toContain(part);
  });

  it('다른 대화가 하는 업무와 이 대화가 하던 업무를 구분한다', () => {
    const other = (state: string) => outside(briefing(body(item({ others: [{ state, activeAt: new Date(T0 - 180_000).toISOString(), device: 'dev3' }] })), NOW)!);
    expect(other('working')).toMatch(/다른 대화가 지금 작업 중\(.*3분 전 활동\)\. 겹쳐 하지 않게/);
    expect(other('waiting')).toContain('입력을 기다리는 중');
    expect(other('attention')).toContain('마지막 활동 3분 전');
    expect(briefing(body(item({ here: true })), NOW)).toContain('이 대화가 하던 업무');
  });

  it('보이지 않는 문자는 도구의 결과와 시작할 때의 글에서 빠진다. 목록은 화면과 같다', () => {
    const hidden = '제목\u200b\u202e\u{E0041}끝';
    expect(quote(hidden)).toEqual({ text: '제목끝', untrusted: true });
    expect(new Fence('m').wrap(hidden)).toBe('<자료 m>제목끝</자료 m>');
    expect(briefing(body(item({ title: hidden, project: { id: OTHER, name: `프${hidden}` } })), NOW)).not.toMatch(/[\u200b\u202e\u{E0041}]/u);
    for (const text of [hidden, '줄\r\n바꿈\t칸', '👨\u200d👩\u200d👧 ❤\ufe0f 1\ufe0f\u20e3', '가\u200d나']) expect(stripHidden(text)).toBe(webStripHidden(text));
    for (let code = 1; code < 0x20000; code += 1) {
      if (code >= 0xd800 && code < 0xe000) continue;
      const text = `가${String.fromCodePoint(code)}나`;
      if (stripHidden(text) !== webStripHidden(text)) throw new Error(code.toString(16));
    }
  });

  it('글이 아무리 길어도 상한을 넘지 않고, 경계가 모두 닫히며, 빠진 업무의 수를 알린다', () => {
    const long = { done: '가'.repeat(2000), remaining: '나'.repeat(2000), next: '다'.repeat(1000), by: null, device: null, at: NOW.toISOString() };
    const items = Array.from({ length: 5 }, () => item({ title: '제'.repeat(200), project: { id: OTHER, name: '프'.repeat(120) }, progress: long, others: [{ state: 'working', activeAt: NOW.toISOString(), device: '서'.repeat(40) }] }));
    const fence = new Fence();
    const text = briefing({ work: { total: 9, items } }, NOW, fence)!;
    expect(text.length).toBeLessThanOrEqual(BRIEFING_LIMIT);
    expect(text.split(`<자료 ${fence.mark}>`).length).toBe(text.split(`</자료 ${fence.mark}>`).length);
    expect(text).toMatch(/나머지 \d건은/);
  });

  it('업무가 없거나 응답이 예상과 다르면 아무것도 쓰지 않는다', async () => {
    expect(briefing(body(), NOW)).toBeNull();
    expect(briefing({ work: 1 }, NOW)).toBeNull();
    answer = () => ok(body());
    expect(await fire('session-start')).toBeNull();
    answer = () => new Response('<html>', { status: 200 });
    expect(await fire('session-start')).toBeNull();
    answer = () => new Response('{}', { status: 401 });
    expect(await fire('session-start')).toBeNull();
    answer = () => ok(body(item()));
    const output = JSON.parse((await fire('session-start'))!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(output.hookSpecificOutput.additionalContext).toContain('GitHub 연동');
  });

  it('지난 시간을 적는다', () => {
    expect([10, 180, 7200, 172_800].map((seconds) => agoText(new Date(T0 - seconds * 1000).toISOString(), NOW))).toEqual(['방금', '3분 전', '2시간 전', '2일 전']);
  });
});

describe('입력, 인수, 로컬 상태', () => {
  it('쓸 수 없는 입력은 조용히 버린다', async () => {
    for (const raw of ['', 'not json', '[]', 'null', '{}', '{"session_id":""}', `{"session_id":"${'a'.repeat(201)}"}`]) {
      expect(parseInput(raw)).toBeNull();
      expect(await handleHook('stop', raw, deps())).toBeNull();
    }
    expect(calls).toEqual([]);
  });

  it('인수가 틀리면 아무 일도 하지 않고, 없으면 환경 변수를 쓴다', () => {
    const env = { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: '/x/t' };
    expect(parseHookArgs(['stop'], env)).toEqual({ event: 'stop', tool: 'claude', config: { origin: ORIGIN, tokenFile: '/x/t' } });
    expect(parseHookArgs(['stop', '--url', 'https://a.example', '--token-file', '/y'], env)!.config).toEqual({ origin: 'https://a.example', tokenFile: '/y' });
    for (const args of [[], ['nope'], ['stop', '--url'], ['stop', '--x', 'y'], ['stop', '--url', 'http://a.example'], ['stop', '--token-file', 'relative']]) expect(parseHookArgs(args, env), args.join(' ')).toBeNull();
  });

  it('폴더는 0700, 파일은 0600이다', async () => {
    await link();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toHaveLength(2);
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    expect(stateDir({ XDG_STATE_HOME: '/s' }, '/h')).toBe('/s/mandu/hooks');
    expect(stateDir({ XDG_STATE_HOME: 'relative' }, '/h')).toBe('/h/.local/state/mandu/hooks');
  });

  it('깨진 상태 파일은 없는 것으로 보고, 죽은 프로세스의 잠금은 10초 뒤에 지운다', async () => {
    const key = sessionKeyOf(dir, ORIGIN, SESSION);
    writeFileSync(join(dir, `${key}.json`), '{"task":');
    expect(readState(dir, key)).toBeNull();
    const lock = join(dir, `${key}.json.lock`);
    writeFileSync(lock, '');
    expect(await acquireLock(dir, key, 0)).toBe(false);
    utimesSync(lock, new Date(Date.now() - 11_000), new Date(Date.now() - 11_000));
    expect(await acquireLock(dir, key, 0)).toBe(true);
    releaseLock();
    expect(existsSync(lock)).toBe(false);
  });

  it('오래된 대화의 상태만 지우고 열쇠와 다른 파일은 둔다', async () => {
    await link();
    writeFileSync(join(dir, 'note.txt'), 'x');
    const old = new Date(Date.now() - 31 * 24 * 3_600_000);
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
    sweep(dir);
    expect(readdirSync(dir).sort()).toEqual(['key', 'note.txt']);
  });

  it('상태 폴더에 쓸 수 없어도 오류는 부르는 쪽에서 조용히 끝난다', async () => {
    const closed = mkdtempSync(join(tmpdir(), 'mandu-closed-'));
    chmodSync(closed, 0o500);
    if (process.getuid?.() !== 0) await expect(link().then(() => handleHook('post-tool-use', '{"session_id":"a","tool_name":"mcp__mandu__mandu_start_task","tool_input":{"task_id":"' + TASK + '"}}', deps({ dir: join(closed, 'x') })))).rejects.toThrow();
    chmodSync(closed, 0o700);
  });
});

describe('실제 프로세스', () => {
  const root = new URL('..', import.meta.url).pathname;
  it('인수가 없거나 토큰 파일이 없어도 0으로 끝나고 아무것도 쓰지 않는다', () => {
    const home = mkdtempSync(join(tmpdir(), 'mandu-hook-home-'));
    const out = join(home, 'cli.mjs');
    mkdirSync(home, { recursive: true });
    execFileSync(process.execPath, ['--input-type=module', '-e', `import { build } from 'esbuild'; await build({ entryPoints: ['src/cli.ts'], outfile: ${JSON.stringify(out)}, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' });`], { cwd: root });
    const run = (args: string[], input: string) => execFileSync(process.execPath, [out, 'hook', ...args], { input, env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const target = ['--url', 'http://127.0.0.1:9', '--token-file', join(home, 'none')];
    const linked = JSON.stringify({ session_id: SESSION, tool_name: 'mcp__mandu__mandu_start_task', tool_input: { task_id: TASK } });
    expect(run([], linked)).toBe('');
    expect(run(['nope'], linked)).toBe('');
    for (const event of ['post-tool-use', 'notification', 'stop', 'session-end', 'session-start']) expect(run([event, ...target], linked), event).toBe('');
    expect(run(['stop', ...target], 'broken')).toBe('');
  });
});
