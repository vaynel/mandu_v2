import type { AgentWork, AgentWorkState, Progress } from './api.js';
import type { Vars } from './i18n-core.js';
import type { MessageKey } from './messages.js';
import type { TagTone } from '../ui/Tag.js';

/* AI 작업의 상태를 화면의 말로 바꾼다. 상태는 서버가 조회할 때 계산해 준 것을 그대로 쓴다. */

/** 상태 칩의 색. 사람이 확인할 것만 주황이다. */
export const WORK_TONE: Record<AgentWorkState, TagTone> = { attention: 'turn', working: 'ok', waiting: 'line', ended: 'neutral' };

/** 지난 시간을 적을 말. 1분이 안 됐거나 시계가 조금 어긋나 앞선 시각이면 방금이다. */
export function agoOf(iso: string, now: number = Date.now()): { key: MessageKey; vars: Vars } {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return { key: 'ago.now', vars: {} };
  if (minutes < 60) return { key: 'ago.minutes', vars: { count: minutes } };
  if (minutes < 60 * 24) return { key: 'ago.hours', vars: { count: Math.floor(minutes / 60) } };
  return { key: 'ago.days', vars: { count: Math.floor(minutes / 60 / 24) } };
}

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
