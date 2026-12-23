import { describe, expect, it } from 'vitest';
import type { Step } from '../src/lib/api.js';
import { actionsOf, daysLate, stepStates, todayIn, trackOf } from '../src/tasks/rules.js';

const step = (key: string, shape: 'step' | 'gate' = 'step', backTo: number | null = null): Step => ({ key, label: key, shape, backTo });
const GENERAL = [step('req'), step('work'), step('check', 'gate', 2)];
const DEV = [step('req'), step('plan'), step('dev'), step('review', 'gate', 3), step('doc'), step('docreview', 'gate', 5), step('approve', 'gate', 3)];
const task = (status: 'todo' | 'active' | 'review' | 'done' | 'canceled', stepPosition: number | null, steps = GENERAL, can = true) => ({
  status,
  steps,
  stepPosition,
  canEdit: can,
  canAdvance: can,
});
const kinds = (value: ReturnType<typeof task>) => actionsOf(value).map((action) => `${action.kind}:${action.target?.key ?? '-'}:${action.column}`);

describe('actionsOf', () => {
  it('할 일에서는 시작만 할 수 있다', () => {
    expect(kinds(task('todo', null))).toEqual(['start:req:active']);
  });

  it('끝나지 않은 선행 업무가 있으면 시작할 수 없다', () => {
    expect(actionsOf({ ...task('todo', null), waitingOn: 1 })).toEqual([]);
    expect(actionsOf({ ...task('todo', null), waitingOn: 0 }).map((action) => action.kind)).toEqual(['start']);
  });

  it('보류 중에는 어떤 이동도 할 수 없다', () => {
    expect(actionsOf({ ...task('todo', null), onHold: true })).toEqual([]);
    expect(actionsOf({ ...task('active', 1), onHold: true })).toEqual([]);
  });

  it('첫 단계에서는 다음으로 넘기거나 할 일로 되돌린다', () => {
    expect(kinds(task('active', 1))).toEqual(['next:work:active', 'unstart:-:todo']);
  });

  it('작업을 넘기면 리뷰 중 열로 간다', () => {
    expect(kinds(task('active', 2))).toEqual(['next:check:review']);
  });

  it('판단 단계에서는 통과시키거나 정해진 단계로 되돌린다', () => {
    const actions = actionsOf(task('review', 3));
    expect(actions.map((action) => [action.kind, action.pass, action.target?.key ?? null, action.column])).toEqual([
      ['next', true, null, 'done'],
      ['back', false, 'work', 'active'],
    ]);
  });

  it('하위 업무가 남아 있으면 마지막 단계에서 되돌리기만 할 수 있다', () => {
    const open = { ...task('review', 3), subtasks: { total: 2, open: 1 } };
    expect(actionsOf(open).map((action) => action.kind)).toEqual(['back']);
    // 마지막이 아닌 단계는 하위 업무가 남아 있어도 넘길 수 있다.
    expect(actionsOf({ ...open, status: 'active', stepPosition: 2 }).map((action) => action.kind)).toEqual(['next']);
    expect(actionsOf({ ...open, subtasks: { total: 2, open: 0 } }).map((action) => action.kind)).toEqual(['next', 'back']);
  });

  it('리뷰 필수 흐름의 코드 리뷰는 문서화로 넘기거나 개발로 되돌린다', () => {
    expect(kinds(task('review', 4, DEV))).toEqual(['next:doc:review', 'back:dev:active']);
    expect(kinds(task('review', 7, DEV))).toEqual(['next:-:done', 'back:dev:active']);
  });

  it('넘길 수 없는 사람에게는 동작이 없다', () => {
    expect(kinds(task('review', 3, GENERAL, false))).toEqual([]);
    expect(kinds(task('todo', null, GENERAL, false))).toEqual([]);
  });

  it('완료했거나 취소한 업무에는 동작이 없다', () => {
    expect(kinds(task('done', 3))).toEqual([]);
    expect(kinds(task('canceled', 2))).toEqual([]);
  });
});

describe('단계 표시', () => {
  it('지난 단계는 끝남, 지금 단계는 현재, 나머지는 예정이다', () => {
    expect(stepStates(task('active', 2))).toEqual(['done', 'now', 'next']);
    expect(stepStates(task('todo', null))).toEqual(['next', 'next', 'next']);
    expect(stepStates(task('done', 3))).toEqual(['done', 'done', 'done']);
  });

  it('카드에는 이전, 현재, 다음 세 단계를 잘라 보여 준다', () => {
    const keys = (value: ReturnType<typeof task>) => trackOf(value).map((item) => `${item.step.key}:${item.state}`);
    expect(keys(task('todo', null, DEV))).toEqual(['req:next', 'plan:next', 'dev:next']);
    expect(keys(task('active', 1, DEV))).toEqual(['req:now', 'plan:next', 'dev:next']);
    expect(keys(task('review', 4, DEV))).toEqual(['dev:done', 'review:now', 'doc:next']);
    expect(keys(task('review', 7, DEV))).toEqual(['doc:done', 'docreview:done', 'approve:now']);
    expect(keys(task('done', 7, DEV))).toEqual(['doc:done', 'docreview:done', 'approve:done']);
  });
});

describe('마감 지연', () => {
  it('프로젝트 시간대의 오늘 날짜를 구한다', () => {
    // 한국은 UTC보다 9시간 빠르다.
    expect(todayIn('Asia/Seoul', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-24');
    expect(todayIn('UTC', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-23');
    expect(todayIn('Not/AZone', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-23');
  });

  it('마감일 다음 날부터 지연으로 센다', () => {
    expect(daysLate('2026-12-24', '2026-12-24')).toBe(0);
    expect(daysLate('2026-12-24', '2026-12-25')).toBe(1);
    expect(daysLate('2026-12-24', '2027-01-03')).toBe(10);
    expect(daysLate('2026-12-24', '2026-12-20')).toBe(0);
    expect(daysLate(null, '2026-12-25')).toBe(0);
  });
});
