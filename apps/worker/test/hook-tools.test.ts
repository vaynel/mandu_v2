import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AiTool } from '../src/ai-tools.js';
import { ACTIVITY_GAP_MS, ASK_GAP_MS, handleHook, type HookDeps, type HookEvent, isQuiet } from '../src/hook.js';
import { idleOutput, isUnattended, parseInput } from '../src/hook-input.js';
import { readState, sessionKeyOf } from '../src/hook-state.js';

/* Codex와 Antigravity의 훅. 도구마다 다른 입력을 같은 신호로 바꾸고, 도구가 기다리는 모양으로 답하는지.
   Codex의 입력은 0.172.0을 실제로 돌려 받은 것이고, Antigravity의 입력은 공식 문서의 예시다. 지키는 것(보내지 않는 값, 신호 줄이기)은 hook.test.ts와 같다. */

const TASK = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const ORIGIN = 'https://mandu.example';
const ID = '01a2b7b7-d23e-7341-85f7-311d8ff29d87';
const CHILD = '01a2b7bc-d301-7433-83cf-938951ad8e09';
const T0 = Date.UTC(2026, 11, 27, 3, 0, 0);

let dir: string;
let clock: number;
let calls: Array<{ url: string; body: Record<string, unknown> }>;
let due: boolean;
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'mandu-hook-tools-')), 'hooks');
  clock = T0;
  calls = [];
  due = false;
});

const work = { work: { total: 1, items: [{ id: TASK, title: 'GitHub 연동', here: false, project: { id: OTHER, name: '만두 개발' }, step: '작업', progress: null, others: [] }] } };
const fire = (tool: AiTool, event: HookEvent, input: object, over: Partial<HookDeps> = {}) =>
  handleHook(event, JSON.stringify(input), {
    tool,
    config: { origin: ORIGIN, tokenFile: '/x/agent.token' },
    dir,
    startedAt: clock,
    now: () => clock,
    fetch: (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(init.body as string) as Record<string, unknown> });
      return new Response(JSON.stringify(String(url).endsWith('/active-work') ? work : { taskId: TASK, progressDue: due }), { status: 200 });
    }) as unknown as typeof fetch,
    readToken: async () => 'token',
    quiet: false,
    ...over,
  });
const signals = () => calls.filter((call) => call.url.endsWith('/agent-signals')).map((call) => call.body.signal);

/** Codex가 모든 훅에 싣는 칸. */
const codex = (event: string, over: object = {}) => ({ session_id: ID, turn_id: 'SECRET-turn', transcript_path: `/home/me/.codex/sessions/SECRET-${ID}.jsonl`, cwd: '/home/me/SECRET-work', hook_event_name: event, model: 'SECRET-model', permission_mode: 'default', ...over });
const codexTool = (name: string, input: object, over: object = {}) => codex('PostToolUse', { tool_name: name, tool_input: input, tool_response: { content: [{ type: 'text', text: 'SECRET-OUTPUT' }] }, tool_use_id: 'call_1', ...over });
/** Antigravity가 모든 훅에 싣는 칸. */
const agy = (event: string, over: object = {}) => ({
  hookEventName: event, cwd: '/workspace/SECRET-project', conversationId: ID, rootConversationId: ID, workspacePaths: ['/workspace/SECRET-project'],
  transcriptPath: `~/.gemini/antigravity/brain/${ID}/.system_generated/logs/SECRET.jsonl`, artifactDirectoryPath: `~/.gemini/antigravity/brain/${ID}`, modelName: 'SECRET-model', lastUserInput: 'SECRET-PROMPT', ...over,
});
const agyTool = (name: string, args: object, over: object = {}) => agy('PostToolUse', { toolCall: { id: 'toolu_01', name, args }, stepIdx: 5, result: 'SECRET-OUTPUT', error: '', ...over });
const agyMandu = (tool: string, args: object, over: object = {}) => agyTool('call_mcp_tool', { ServerName: 'mandu', ToolName: tool, Arguments: args }, over);
const agyStop = (over: object = {}) => agy('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false, ...over });

const start: Record<'codex' | 'antigravity', () => object> = {
  codex: () => codexTool('mcp__mandu__mandu_start_task', { task_id: TASK, version: 3, note: 'SECRET-NOTE' }),
  antigravity: () => agyMandu('mandu_start_task', { task_id: TASK, version: 3, note: 'SECRET-NOTE' }),
};
const shell = { codex: () => codexTool('Bash', { command: 'SECRET-COMMAND' }), antigravity: () => agyTool('run_command', { CommandLine: 'SECRET-COMMAND' }) };
const stop = { codex: () => codex('Stop', { stop_hook_active: false, last_assistant_message: 'SECRET-MESSAGE' }), antigravity: () => agyStop() };

describe.each(['codex', 'antigravity'] as const)('%s', (tool) => {
  it('연결, 활동, 입력 대기를 같은 신호로 보내고, 본문에는 허용한 칸만 있다. 대화와 명령과 폴더와 원래 번호는 나가지 않는다', async () => {
    await fire(tool, 'post-tool-use', start[tool]());
    clock += ACTIVITY_GAP_MS;
    await fire(tool, 'post-tool-use', shell[tool]());
    await fire(tool, 'stop', stop[tool]());
    await fire(tool, 'session-start', tool === 'codex' ? codex('SessionStart', { source: 'compact' }) : agy('SessionStart'));
    expect(signals()).toEqual(['link', 'activity', 'stop']);
    for (const { body } of calls.slice(0, 3)) {
      expect(Object.keys(body).sort()).toEqual(['at', 'session', 'signal', ...(body.signal === 'link' ? ['taskId'] : []), 'tool']);
      expect(body.tool).toBe(tool);
    }
    expect(Object.keys(calls[3]!.body)).toEqual(['session']);
    expect(JSON.stringify(calls)).not.toMatch(new RegExp(`SECRET|${ID}|/home/|/workspace|\\.gemini|\\.codex`));
    for (const name of readdirSync(dir)) expect(`${name} ${readFileSync(join(dir, name), 'utf8')}`).not.toMatch(new RegExp(`SECRET|${ID}`));
  });

  it('조회와 다른 서버의 도구로는 잇지 않고, 이어지지 않은 대화는 아무것도 보내지 않는다', async () => {
    const task = { task_id: TASK };
    const others = tool === 'codex' ? [codexTool('mcp__mandu__mandu_get_context', task), codexTool('mcp__other__start_task', task), codexTool('mandu_start_task', task)] : [agyMandu('mandu_get_context', task), agyMandu('start_task', task), agyTool('mandu_start_task', task), agyTool('call_mcp_tool', { Arguments: task })];
    for (const input of [...others, shell[tool]()]) await fire(tool, 'post-tool-use', input);
    await fire(tool, 'stop', stop[tool]());
    expect(calls).toEqual([]);
  });

  it('때가 됐으면 그 도구의 방식으로 한 번만 이어 가게 하고, 훅 때문에 이어 가는 중이면 청하지 않는다', async () => {
    due = true;
    await fire(tool, 'post-tool-use', start[tool]());
    clock += ASK_GAP_MS;
    const again = tool === 'codex' ? codex('Stop', { stop_hook_active: true }) : agyStop({ executionNum: 1, continuationActive: true });
    expect(await fire(tool, 'stop', again)).toBeNull();
    clock += 1000;
    const output = JSON.parse((await fire(tool, 'stop', stop[tool]()))!) as Record<string, string>;
    expect(Object.keys(output)).toEqual(['decision', 'reason']);
    expect(output.decision).toBe(tool === 'codex' ? 'block' : 'continue');
    expect(output.reason).toContain(TASK);
    clock += 1000;
    expect(await fire(tool, 'stop', stop[tool]())).toBeNull();
  });

  it('사람이 보고 있지 않은 실행에는 글을 넣지 않고 신호는 보낸다', async () => {
    due = true;
    expect(await fire(tool, 'session-start', tool === 'codex' ? codex('SessionStart') : agy('SessionStart'), { quiet: true })).toBeNull();
    await fire(tool, 'post-tool-use', start[tool]());
    clock += ASK_GAP_MS;
    expect(await fire(tool, 'stop', stop[tool](), { quiet: true })).toBeNull();
    expect(signals()).toEqual(['link', 'stop']);
  });

  it('같은 번호라도 도구가 다르면 다른 대화다', async () => {
    await fire(tool, 'post-tool-use', start[tool]());
    expect(calls[0]!.body.session).not.toBe(sessionKeyOf(dir, ORIGIN, ID));
    expect(readState(dir, sessionKeyOf(dir, ORIGIN, ID))).toBeNull();
  });
});

describe('Codex에만 있는 것', () => {
  it('시작할 때의 글을 additionalContext로 준다', async () => {
    const output = JSON.parse((await fire('codex', 'session-start', codex('SessionStart', { source: 'startup' })))!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(output.hookSpecificOutput.additionalContext).toContain('GitHub 연동');
  });

  it('승인을 기다리거나 사용자가 중단하면 입력 대기이고 아무것도 청하지 않는다. 다음 도구에서 바로 작업 중으로 돌아온다. 끝나면 종료다', async () => {
    due = true;
    await fire('codex', 'post-tool-use', start.codex());
    clock += ASK_GAP_MS;
    expect(await fire('codex', 'notification', codex('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'SECRET', description: 'SECRET' } }))).toBeNull();
    clock += 1000;
    await fire('codex', 'post-tool-use', shell.codex());
    clock += 1000;
    expect(await fire('codex', 'interrupt', codex('Interrupt'))).toBeNull();
    clock += 1000;
    await fire('codex', 'session-end', codex('SessionEnd', { reason: 'other' }));
    expect(signals()).toEqual(['link', 'stop', 'activity', 'stop', 'end']);
  });

  it('하위 에이전트의 도구는 본 대화의 활동이고 업무를 바꾸지 않는다', async () => {
    await fire('codex', 'post-tool-use', start.codex());
    clock += ACTIVITY_GAP_MS;
    await fire('codex', 'post-tool-use', codexTool('mcp__mandu__mandu_report_progress', { task_id: OTHER }, { agent_id: CHILD, agent_type: 'default' }));
    expect(signals()).toEqual(['link', 'activity']);
  });

  it('비대화형은 띄운 명령으로 가리고, 볼 수 없으면 대화 파일의 첫 줄로 가린다', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mandu-rollout-')), 'rollout.jsonl');
    const raw = JSON.stringify(codex('SessionStart', { transcript_path: file }));
    const by = (args: string[] | null) => isUnattended('codex', raw, () => args);
    writeFileSync(file, `{"type":"session_meta","payload":{"originator":"codex_exec","source":"exec","base_instructions":"${'x'.repeat(9000)}"}}\n`);
    expect([by(['exec', 'do it']), by(['-m', 'x', 'exec']), by(['app-server', '--listen', 'unix://']), by([]), by(null)]).toEqual([true, true, false, false, true]);
    writeFileSync(file, '{"type":"session_meta","payload":{"source":"cli"}}\n{"text":"\\"source\\":\\"exec\\""}\n{"source":"exec"}\n');
    expect(by(null)).toBe(false);
    expect(isUnattended('codex', '{"transcript_path":null}', () => null)).toBe(false);
    // Claude Code가 띄운 Codex에도 넘어오는 변수로 가리지 않는다.
    expect(isQuiet({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, 'codex')).toBe(false);
    expect(isQuiet({ MANDU_HOOKS_QUIET: '1' }, 'codex')).toBe(true);
  });
});

describe('Antigravity에만 있는 것', () => {
  it('시작할 때의 글을 injectSteps의 systemMessage로 주고, 하위 에이전트에는 주지 않는다', async () => {
    const output = JSON.parse((await fire('antigravity', 'session-start', agy('SessionStart')))!) as { injectSteps: Array<{ systemMessage: { systemMessage: string } }> };
    expect(output.injectSteps).toHaveLength(1);
    expect(output.injectSteps[0]!.systemMessage.systemMessage).toContain('GitHub 연동');
    calls = [];
    expect(await fire('antigravity', 'session-start', agy('SessionStart', { conversationId: CHILD }))).toBeNull();
    expect(calls).toEqual([]);
  });

  it('하위 에이전트의 활동은 맨 위 대화의 것이고, 하위 에이전트가 멈춰도 본 대화는 작업 중이다', async () => {
    await fire('antigravity', 'post-tool-use', start.antigravity());
    clock += ACTIVITY_GAP_MS;
    await fire('antigravity', 'post-tool-use', agyTool('run_command', {}, { conversationId: CHILD }));
    await fire('antigravity', 'stop', agyStop({ conversationId: CHILD }));
    expect(signals()).toEqual(['link', 'activity']);
    expect(calls[1]!.body.session).toBe(calls[0]!.body.session);
  });

  it('미리 불러 둔 MCP 도구와 글로 온 인수도 알아보고, 실패한 호출로는 잇지 않는다', () => {
    const read = (input: object) => parseInput(JSON.stringify(input), 'antigravity')!.taskId;
    expect(read(agyTool('mcp_mandu_mandu_start_task', { task_id: TASK }))).toBe(TASK);
    expect(read(agyTool('call_mcp_tool', { ServerName: 'mandu', ToolName: 'mandu_start_task', Arguments: JSON.stringify({ task_id: TASK }) }))).toBe(TASK);
    expect(read(agyMandu('mandu_start_task', { task_id: TASK }, { error: 'forbidden' }))).toBeNull();
    expect(read(agyMandu('mandu_start_task', { task_id: '../me' }))).toBeNull();
  });

  it('백그라운드 작업이 남았으면 활동이고, 중단이나 오류로 멈췄으면 입력 대기만 알리고 청하지 않는다', async () => {
    due = true;
    await fire('antigravity', 'post-tool-use', start.antigravity());
    clock += ASK_GAP_MS;
    expect(await fire('antigravity', 'stop', agyStop({ fullyIdle: false }))).toBeNull();
    for (const terminationReason of ['USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS']) {
      clock += 1000;
      expect(await fire('antigravity', 'stop', agyStop({ terminationReason })), terminationReason).toBeNull();
    }
    expect(signals()).toEqual(['link', 'activity', 'stop', 'stop', 'stop']);
  });

  it('할 말이 없어도 JSON으로 답한다. 허용한다는 답은 질문하는 도구에만 한다', () => {
    const before = (name: string) => idleOutput('antigravity', JSON.stringify(agy('PreToolUse', { toolCall: { name, args: {} } })));
    expect(before('ask_question')).toBe('{"decision":"allow"}');
    expect(before('run_command')).toBe('{}');
    expect(idleOutput('antigravity', 'broken')).toBe('{}');
    expect(idleOutput('codex', '{}')).toBe('');
  });
});
