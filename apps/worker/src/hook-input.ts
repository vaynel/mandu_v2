import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { AiTool } from './ai-tools.js';

/* 도구마다 다른 훅의 입력과 출력을 같은 모양으로 바꾼다. 나머지(hook.ts)는 도구를 구분하지 않는다.
   - Claude Code와 Codex는 칸이 같다(session_id, tool_name, tool_input, agent_id, stop_hook_active). 백그라운드 작업의 칸은 Claude Code에만 있다.
   - Antigravity는 conversationId와 toolCall을 쓰고, 이벤트마다 JSON을 돌려받아야 한다.
   Codex 0.172.0은 실제로 돌려 확인했고, Antigravity는 공식 문서의 예시 입력을 기준으로 한다(docs/08의 4.4.4). */

/** 자기가 책임자인 업무에 쓰는 도구. 이것을 부르면 대화를 그 업무에 잇는다. 조회, 새 업무 등록, 남의 업무에도 하는 일(리뷰, 수정 요청)은 넣지 않는다. */
export const LINKING_TOOLS: ReadonlySet<string> = new Set([
  'mandu_start_task',
  'mandu_update_task',
  'mandu_report_progress',
  'mandu_record_progress',
  'mandu_attach_image',
  'mandu_link_pr',
  'mandu_unlink_pr',
  'mandu_advance_task',
  'mandu_set_reviewer',
  'mandu_request_decision',
  'mandu_record_decision',
]);
const MCP_TOOL = /^mcp__[A-Za-z0-9_-]+?__(mandu_[a-z_]+)$/;
/** Antigravity가 미리 불러 두는 MCP 도구의 이름(mcp_<서버>_<도구>). 기본은 call_mcp_tool의 인수에 이름이 들어 있다. */
const EAGER_MCP_TOOL = /^mcp_[A-Za-z0-9_-]+?_(mandu_[a-z_]+)$/;
const MANDU_TOOL = /^mandu_[a-z_]+$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface HookInput {
  sessionId: string;
  /** mandu 도구를 불렀으면 그 이름. */
  tool: string | null;
  /** 이을 업무. 자기 업무에 쓰는 도구를 불렀을 때만 있다. */
  taskId: string | null;
  /** 훅이 이어 가게 해서 하는 중인지. */
  stopHookActive: boolean;
  /** 하위 에이전트 안에서 불린 훅인지. sessionId는 본 대화의 것이다. */
  subagent: boolean;
  /** 백그라운드 작업이나 예약된 재개가 남아 있는지. 무엇인지는 보지 않는다. */
  pendingWork: boolean;
  /** 답을 마쳐서 멈춘 것인지. 사용자가 중단했거나 오류로 멈췄으면 거짓이고, 진행 상황을 청하지 않는다. */
  finished: boolean;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const someEntry = (value: unknown): boolean => Array.isArray(value) && value.length > 0;
const validId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= 200;

function parseJson(raw: string): Json | null {
  try {
    const value: unknown = JSON.parse(raw);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function taskIdOf(tool: string | null, args: unknown): string | null {
  const taskId = tool !== null && LINKING_TOOLS.has(tool) && isObject(args) ? args.task_id : undefined;
  return typeof taskId === 'string' && UUID.test(taskId) ? taskId : null;
}

function parseAntigravity(input: Json): HookInput | null {
  // 하위 에이전트는 자기 대화 번호를 쓰고, 맨 위 대화의 번호를 따로 알려 준다.
  const root = validId(input.rootConversationId) ? input.rootConversationId : input.conversationId;
  if (!validId(input.conversationId) || !validId(root)) return null;
  const call = isObject(input.toolCall) ? input.toolCall : {};
  const args = isObject(call.args) ? call.args : {};
  let tool: string | null = null;
  let toolArgs: unknown = args;
  if (call.name === 'call_mcp_tool') {
    tool = typeof args.ToolName === 'string' && MANDU_TOOL.test(args.ToolName) ? args.ToolName : null;
    toolArgs = typeof args.Arguments === 'string' ? parseJson(args.Arguments) : args.Arguments;
  } else if (typeof call.name === 'string') {
    tool = EAGER_MCP_TOOL.exec(call.name)?.[1] ?? null;
  }
  // 실패한 호출에도 훅이 불린다. 실패한 쓰기로는 잇지 않는다.
  const failed = typeof input.error === 'string' && input.error !== '';
  return {
    sessionId: root,
    tool: failed ? null : tool,
    taskId: failed ? null : taskIdOf(tool, toolArgs),
    stopHookActive: input.continuationActive === true,
    subagent: root !== input.conversationId,
    pendingWork: input.fullyIdle === false,
    finished: input.terminationReason === undefined || input.terminationReason === 'NO_TOOL_CALL',
  };
}

/** 훅의 입력에서 쓰는 값만 꺼낸다. 나머지는 버린다. 쓸 수 없는 입력이면 null. */
export function parseInput(raw: string, tool: AiTool = 'claude'): HookInput | null {
  const input = parseJson(raw);
  if (input === null) return null;
  if (tool === 'antigravity') return parseAntigravity(input);
  if (!validId(input.session_id)) return null;
  const name = typeof input.tool_name === 'string' ? (MCP_TOOL.exec(input.tool_name)?.[1] ?? null) : null;
  return {
    sessionId: input.session_id,
    tool: name,
    taskId: taskIdOf(name, input.tool_input),
    stopHookActive: input.stop_hook_active === true,
    subagent: typeof input.agent_id === 'string',
    pendingWork: someEntry(input.background_tasks) || someEntry(input.session_crons),
    finished: true,
  };
}

/** 시작할 때의 글을 모델에 전달하는 출력. */
export const contextOutput = (tool: AiTool, text: string): string =>
  JSON.stringify(tool === 'antigravity' ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } });

/** 멈추지 않고 이어 가게 하는 출력. */
export const continueOutput = (tool: AiTool, reason: string): string => JSON.stringify({ decision: tool === 'antigravity' ? 'continue' : 'block', reason });

/**
 * 할 말이 없을 때의 출력. Antigravity는 빈 출력을 잘못된 JSON으로 볼 수 있어 빈 객체를 준다.
 * 질문하는 도구(ask_question) 앞에서는 그대로 진행하라고 답한다. 다른 도구의 허용 여부에는 답하지 않는다.
 */
export function idleOutput(tool: AiTool, raw: string): string {
  if (tool !== 'antigravity') return '';
  const input = parseJson(raw);
  const asks = input?.hookEventName === 'PreToolUse' && isObject(input.toolCall) && input.toolCall.name === 'ask_question';
  return asks ? '{"decision":"allow"}' : '{}';
}

/** 이 프로세스를 띄운 위쪽 프로세스 가운데 이름이 name인 것의 인수. 리눅스가 아니거나 찾지 못하면 null. */
function ancestorArgs(name: string): string[] | null {
  try {
    let pid = process.ppid;
    for (let depth = 0; depth < 4 && pid > 1; depth += 1) {
      const [program = '', ...args] = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (basename(program) === name) return args;
      // 괄호 안의 프로그램 이름에 빈칸이 있을 수 있어 닫는 괄호 뒤부터 센다. 상태 다음이 부모의 번호다.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    }
  } catch {
    // 읽을 수 없으면 모르는 것으로 본다.
  }
  return null;
}

/** 대화 파일의 첫머리(세션의 정보가 든 첫 줄의 앞부분)만 읽는다. */
function transcriptHead(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) return '';
  let file: number | null = null;
  try {
    file = openSync(path, 'r');
    const head = Buffer.alloc(4096);
    return head.toString('utf8', 0, readSync(file, head, 0, head.length, 0)).split('\n')[0]!;
  } catch {
    return '';
  } finally {
    if (file !== null) closeSync(file);
  }
}

/**
 * 사람이 보고 있지 않은 실행인지(codex exec, agy -p). 결과만 쓰는 스크립트의 답이 바뀌지 않게 글을 넣지 않으려는 것이다.
 * Codex는 훅에 실행 방식을 알려 주지 않는다. 띄운 명령으로 가리고, 볼 수 없는 운영체제에서는 대화 파일의 첫 줄에 적힌 것(source)으로 가린다.
 * 읽은 명령과 파일의 내용은 여기서 버린다.
 */
export function isUnattended(tool: AiTool, raw: string, argsOf: (name: string) => string[] | null = ancestorArgs): boolean {
  if (tool === 'codex') {
    const args = argsOf('codex');
    return args === null ? /"source":"exec"/.test(transcriptHead(parseJson(raw)?.transcript_path)) : args.some((arg) => arg === 'exec' || arg === 'e' || arg === 'review');
  }
  if (tool === 'antigravity') return (argsOf('agy') ?? []).some((arg) => /^(-p|--print|--prompt)(=|$)/.test(arg));
  return false;
}
