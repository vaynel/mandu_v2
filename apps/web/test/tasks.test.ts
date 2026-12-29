import { describe, expect, it } from 'vitest';
import type { Step, TaskRevision } from '../src/lib/api.js';
import { actionsOf, daysLate, inspectionStep, stepRecords, stepStates, todayIn, trackOf } from '../src/tasks/rules.js';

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

  it('작업이 멈춘 결정 요청이 있으면 판단 단계로 넘기거나 완료할 수 없고, 작업 단계로 넘기기와 되돌리기는 된다', () => {
    const paused = (stepPosition: number, status: 'active' | 'review' = 'active') => actionsOf({ ...task(status, stepPosition), decisionPending: true }).map((action) => action.kind);
    expect(paused(1)).toEqual(['next', 'unstart']);
    expect(paused(2)).toEqual([]);
    expect(paused(3, 'review')).toEqual(['back']);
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

describe('stepRecords', () => {
  const ref = (key: string | null) => (key === null ? null : { key, label: key });
  let version = 1;
  /** 단계를 옮긴 기록 한 건. 시각은 버전 순서대로 한 분씩 늦다. */
  const move = (by: string | null, from: string | null, to: string | null, status?: string): TaskRevision => {
    version += 1;
    return {
      version,
      at: `2026-12-23T00:${String(version).padStart(2, '0')}:00Z`,
      by,
      byKind: by === null ? null : 'human',
      requestedBy: null,
      requestedByKind: null, device: null,
      changes: { step: { from: ref(from), to: ref(to) }, ...(status === undefined ? {} : { status: { from: 'x', to: status } }) },
    };
  };
  /** 마지막 단계를 넘겨 완료한 기록. 서버는 단계를 그대로 두고 상태만 완료로 바꾼다. */
  const finish = (by: string | null): TaskRevision => {
    version += 1;
    return { version, at: `2026-12-23T00:${String(version).padStart(2, '0')}:00Z`, by, byKind: by === null ? null : 'human', requestedBy: null, requestedByKind: null, device: null, changes: { status: { from: 'review', to: 'done' } } };
  };
  /** 오래된 것부터 적고, 서버처럼 최근 것부터 돌려준다. */
  const history = (...items: TaskRevision[]) => items.reverse();
  const summary = (steps: Step[], items: TaskRevision[]) => stepRecords(steps, items).map((record) => record.moves.map((item) => `${item.kind}:${item.by}:${item.to?.key ?? '-'}`));

  it('다시 열어 같은 단계 이름을 바꿔도 이전 검수에는 그때의 이름을 쓴다', () => {
    const original = { key: 'work', label: '초안 작성' };
    const arrival = move('alice', 'req', 'work');
    arrival.changes.step!.to = original;
    const departure = move('alice', 'work', 'check');
    departure.changes.step!.from = original;
    const reset = move('alice', 'check', null, 'todo');
    const renamed = move('alice', null, 'work');
    renamed.changes.step!.to = { key: 'work', label: '자료 조사' };
    const items = history(arrival, departure, reset, renamed);
    expect(inspectionStep(items, { step: 'work', at: arrival.at })).toEqual(original);
    expect(inspectionStep(items, { step: 'work', at: departure.at })).toEqual(original);
    expect(inspectionStep(items, { step: 'work', at: renamed.at })?.label).toBe('자료 조사');
    expect(inspectionStep([renamed], { step: 'work', at: arrival.at })).toBeNull();
  });

  it('단계 이동이 없으면 단계마다 빈 기록을 준다', () => {
    const other: TaskRevision = { version: 1, at: '2026-12-23T00:00:00Z', by: 'alice', byKind: 'human', requestedBy: null, requestedByKind: null, device: null, changes: { title: { from: 'a', to: 'b' } } };
    expect(stepRecords(GENERAL, [other])).toEqual([
      { moves: [], arrivedAt: null },
      { moves: [], arrivedAt: null },
      { moves: [], arrivedAt: null },
    ]);
  });

  it('작업 단계는 넘긴 사람과 시각을, 판단 단계는 통과를 남긴다', () => {
    const items = history(move('alice', null, 'req', 'active'), move('alice', 'req', 'work'), move('alice', 'work', 'check', 'review'), finish('bob'));
    expect(summary(GENERAL, items)).toEqual([['next:alice:work'], ['next:alice:check'], ['pass:bob:-']]);
    const records = stepRecords(GENERAL, items);
    expect(records[1]!.moves[0]!.at).toBe(items[1]!.at);
    // 들어온 시각은 그 단계로 옮긴 기록의 시각이다.
    expect(records[2]!.arrivedAt).toBe(items[1]!.at);
    expect(records[0]!.arrivedAt).toBe(items[3]!.at);
  });

  it('판단 단계에서 돌려보낸 뒤 다시 통과하면 둘 다 최근 것부터 남는다', () => {
    const items = history(
      move('alice', null, 'req', 'active'),
      move('alice', 'req', 'work'),
      move('alice', 'work', 'check', 'review'),
      move('bob', 'check', 'work', 'active'),
      move('alice', 'work', 'check', 'review'),
      finish('carol'),
    );
    expect(summary(GENERAL, items)).toEqual([['next:alice:work'], ['next:alice:check', 'next:alice:check'], ['pass:carol:-', 'back:bob:work']]);
    const records = stepRecords(GENERAL, items);
    // 다시 들어온 시각이 먼저 들어온 시각을 덮는다.
    expect(records[2]!.arrivedAt).toBe(items[1]!.at);
    expect(records[1]!.arrivedAt).toBe(items[2]!.at);
  });

  it('여러 단계를 건너 돌려보낸 것도 돌려보낸 기록이다', () => {
    const items = history(move('alice', 'docreview', 'approve'), move('dave', 'approve', 'dev', 'active'));
    expect(summary(DEV, items)).toEqual([[], [], [], [], [], ['pass:alice:approve'], ['back:dave:dev']]);
  });

  it('시작을 취소하거나 다시 열면 시작 전으로 돌아간 기록이다', () => {
    const items = history(move('alice', null, 'req', 'active'), move('alice', 'req', null, 'todo'));
    expect(summary(GENERAL, items)).toEqual([['reset:alice:-'], [], []]);
    // 완료한 업무를 다시 열면 마지막 단계에서 시작 전으로 돌아간다.
    expect(summary(GENERAL, history(finish('bob'), move('alice', 'check', null, 'todo')))).toEqual([[], [], ['reset:alice:-', 'pass:bob:-']]);
  });

  it('마지막 단계가 작업이면 완료는 넘긴 기록이다', () => {
    expect(summary([step('req'), step('work')], [finish('alice')])).toEqual([[], ['next:alice:-']]);
  });

  it('넘긴 사람을 모르면 null로 두고, 지금 흐름에 없는 단계의 기록은 버린다', () => {
    const items = history(move(null, 'req', 'work'), move('alice', 'gone', 'work'), move('alice', 'work', 'gone'));
    expect(summary(GENERAL, items)).toEqual([['next:null:work'], [], []]);
  });

  it('모양이 맞지 않는 기록은 건너뛴다', () => {
    const broken: TaskRevision = { version: 9, at: '2026-12-23T01:00:00Z', by: 'alice', byKind: 'human', requestedBy: null, requestedByKind: null, device: null, changes: { step: { from: 'req', to: 3 } } };
    expect(summary(GENERAL, [broken])).toEqual([[], [], []]);
  });
});
