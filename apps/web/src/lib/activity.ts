import type { AgentWork, AgentWorkState, Progress } from './api.js';
import type { Vars } from './i18n-core.js';
import type { MessageKey } from './messages.js';
import type { TagTone } from '../ui/Tag.js';

/* AI 작업의 상태를 화면의 말로 바꾼다. 서버가 조회할 때 계산한 상태에서 출발하고, 켜 둔 동안 지난 시간만 화면이 더 계산한다. */

/** 상태 칩의 색. 사람이 확인할 것만 주황이다. */
export const WORK_TONE: Record<AgentWorkState, TagTone> = { attention: 'turn', working: 'ok', waiting: 'line', ended: 'neutral' };

/** 활동이 없으면 확인이 필요하다고 보는 시간. 서버(mandu_private.agent_idle_limit)와 함께 고친다. */
const IDLE_MS = 30 * 60_000;
/** 켜 둔 화면이 현황을 다시 읽는 간격. 이어진 대화가 활동을 알리는 간격과 같다. */
export const WORK_REFRESH_MS = 5 * 60_000;
const STATE_ORDER: AgentWorkState[] = ['attention', 'working', 'waiting', 'ended'];

/** 지금의 상태. 읽은 뒤에 30분을 넘겼으면 다시 읽지 않아도 확인 필요다. */
export const stateAt = (work: Pick<AgentWork, 'state' | 'activeAt'>, now: number): AgentWorkState =>
  work.state === 'working' && now - new Date(work.activeAt).getTime() >= IDLE_MS ? 'attention' : work.state;

/** 지금의 상태로 바꾸고 확인 필요가 먼저 오게 다시 놓는다. 같은 상태 안의 순서는 서버가 준 그대로다. */
export function refreshed<T extends AgentWork>(items: T[], now: number): T[] {
  return items.map((item) => ({ ...item, state: stateAt(item, now) })).sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
}

/** 지난 시간을 적을 말. 1분이 안 됐거나 시계가 조금 어긋나 앞선 시각이면 방금이다. */
export function agoOf(iso: string, now: number): { key: MessageKey; vars: Vars } {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return { key: 'ago.now', vars: {} };
  if (minutes < 60) return { key: 'ago.minutes', vars: { count: minutes } };
  if (minutes < 60 * 24) return { key: 'ago.hours', vars: { count: Math.floor(minutes / 60) } };
  return { key: 'ago.days', vars: { count: Math.floor(minutes / 60 / 24) } };
}

/** AI 도구의 이름. 서버가 새 도구를 먼저 알게 되면 받은 이름을 그대로 보인다. */
const TOOL_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
export const toolLabel = (tool: string): string => TOOL_LABEL[tool] ?? tool;

/** 대화를 닫아도 알려 주지 않는 도구. */
const NO_END: ReadonlySet<string> = new Set(['antigravity']);
/** 입력 대기로 남아 있지만 대화가 이미 닫혔을 수 있는지. 종료를 알리지 않는 도구가 30분 넘게 조용할 때다. */
export const endUnknown = (work: Pick<AgentWork, 'state' | 'activeAt' | 'tool'>, now: number): boolean =>
  work.state === 'waiting' && NO_END.has(work.tool) && now - new Date(work.activeAt).getTime() >= IDLE_MS;

const LINE_LENGTH = 120;
/** 목록의 한 줄에 놓을 글. 줄바꿈을 없애고 길면 줄인다. 전체는 업무 상세에서 읽는다. */
export function oneLine(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length <= LINE_LENGTH ? chars.join('') : `${chars.slice(0, LINE_LENGTH).join('')}…`;
}

/** 현황의 한 줄에 보일 진행 상황. 하는 중이면 다음 작업을, 멈췄거나 끝났으면 남은 작업을 먼저 보인다. */
export function progressLine(state: AgentWork['state'], progress: Progress | null): { key: MessageKey; vars: Vars } {
  if (progress === null) return { key: 'work.progress.none', vars: {} };
  const next = { key: 'work.line.next' as const, vars: { text: oneLine(progress.next) } };
  const remaining = { key: 'work.line.remaining' as const, vars: { text: oneLine(progress.remaining) } };
  const [first, second] = state === 'working' || state === 'waiting' ? [next, remaining] : [remaining, next];
  return first.vars.text !== '' ? first : second.vars.text !== '' ? second : { key: 'work.line.nothing', vars: {} };
}
