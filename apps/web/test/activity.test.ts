import { describe, expect, it } from 'vitest';
import { agoOf, oneLine, progressLine, refreshed, stateAt } from '../src/lib/activity.js';
import type { AgentWork, Progress } from '../src/lib/api.js';

/* AI 작업의 상태를 화면의 말로 바꾸는 규칙. */

const NOW = Date.UTC(2026, 11, 27, 3);
const ago = (seconds: number) => agoOf(new Date(NOW - seconds * 1000).toISOString(), NOW);
const progress = (over: Partial<Progress>): Progress => ({ done: '', remaining: '', next: '', by: null, device: null, at: '', ...over });

describe('AI 작업의 말', () => {
  it('지난 시간을 분, 시간, 일로 적고, 앞선 시각은 방금으로 적는다', () => {
    expect([ago(-90), ago(59)].map((item) => item.key)).toEqual(['ago.now', 'ago.now']);
    expect([ago(60), ago(3599), ago(3600), ago(86_399), ago(86_400)].map((item) => [item.key, item.vars.count])).toEqual([['ago.minutes', 1], ['ago.minutes', 59], ['ago.hours', 1], ['ago.hours', 23], ['ago.days', 1]]);
  });

  it('하는 중이면 다음 작업을, 멈췄거나 끝났으면 남은 작업을 먼저 보인다', () => {
    const both = progress({ remaining: '시험', next: '화면' });
    expect(progressLine('working', both)).toEqual({ key: 'work.line.next', vars: { text: '화면' } });
    expect(progressLine('waiting', both).key).toBe('work.line.next');
    expect(progressLine('attention', both)).toEqual({ key: 'work.line.remaining', vars: { text: '시험' } });
    expect(progressLine('ended', progress({ done: '모두' })).key).toBe('work.line.nothing');
    expect(progressLine('working', progress({ remaining: '시험' })).key).toBe('work.line.remaining');
    expect(progressLine('working', null).key).toBe('work.progress.none');
  });

  it('읽은 뒤에 30분을 넘긴 작업만 확인 필요로 바꾸고 맨 앞에 놓는다', () => {
    const work = (id: string, state: AgentWork['state'], minutes: number) => ({ id, state, activeAt: new Date(NOW - minutes * 60_000).toISOString() }) as AgentWork;
    expect([work('a', 'working', 29), work('a', 'working', 30), work('a', 'waiting', 600), work('a', 'ended', 600)].map((item) => stateAt(item, NOW))).toEqual(['working', 'attention', 'waiting', 'ended']);
    expect(refreshed([work('new', 'working', 1), work('old', 'working', 31), work('wait', 'waiting', 40)], NOW).map((item) => item.id)).toEqual(['old', 'new', 'wait']);
  });

  it('여러 줄의 긴 글을 한 줄로 줄인다', () => {
    expect(oneLine(' 하나\n둘 ')).toBe('하나 둘');
    expect(Array.from(oneLine('가'.repeat(500)))).toHaveLength(121);
  });
});
