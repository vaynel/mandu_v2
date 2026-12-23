import type { Step, TaskCard, TaskStatus } from '../lib/api.js';

export type Movable = Exclude<TaskStatus, 'canceled'>;
/** 끌어 옮길 때 싣는 자료의 형식. 다른 곳에서 끌어온 글자가 업무 번호로 읽히지 않게 따로 둔다. */
export const TASK_DRAG = 'application/x-mandu-task';
export const COLUMNS: Movable[] = ['todo', 'active', 'review', 'done'];

type Flowing = Pick<TaskCard, 'status' | 'steps' | 'stepPosition' | 'canEdit' | 'canAdvance'> & Partial<Pick<TaskCard, 'subtasks' | 'waitingOn' | 'onHold'>>;

/** 사람이 지금 고를 수 있는 동작 하나. 서버가 같은 규칙으로 다시 확인한다. */
export interface Action {
  kind: 'start' | 'unstart' | 'next' | 'back';
  /** 이 동작으로 가게 되는 단계. 완료로 가면 null. */
  target: Step | null;
  /** 판단 단계에서 통과시키는 동작인지. */
  pass: boolean;
  /** 이 동작 뒤에 업무가 놓이는 열. */
  column: Movable;
}

function columnOf(step: Step | undefined, steps: Step[]): Movable {
  if (step === undefined) return 'done';
  // 첫 판단 단계부터는 리뷰 중 열이다. 그 앞은 진행 중.
  const firstGate = steps.findIndex((item) => item.shape === 'gate');
  return firstGate >= 0 && steps.indexOf(step) >= firstGate ? 'review' : 'active';
}

/**
 * 지금 단계에서 할 수 있는 동작. 열을 건너뛰는 이동은 없고 단계를 하나씩 넘긴다.
 * 주된 동작(다음 단계, 통과)이 먼저 온다.
 */
export function actionsOf(task: Flowing): Action[] {
  const { steps, stepPosition } = task;
  // 보류 중에는 어떤 이동도 할 수 없다.
  if (task.onHold === true) return [];
  if (task.status === 'todo') {
    // 끝나지 않은 선행 업무가 있으면 시작할 수 없다.
    return task.canEdit && (task.waitingOn ?? 0) === 0 ? [{ kind: 'start', target: steps[0] ?? null, pass: false, column: columnOf(steps[0], steps) }] : [];
  }
  if ((task.status !== 'active' && task.status !== 'review') || stepPosition === null) return [];
  const current = steps[stepPosition - 1];
  if (current === undefined) return [];
  const actions: Action[] = [];
  if (task.canAdvance) {
    const next = steps[stepPosition];
    // 하위 업무가 남아 있으면 마지막 단계를 넘겨 완료할 수 없다. 되돌리는 것은 할 수 있다.
    if (next !== undefined || (task.subtasks?.open ?? 0) === 0) {
      actions.push({ kind: 'next', target: next ?? null, pass: current.shape === 'gate', column: columnOf(next, steps) });
    }
    if (current.shape === 'gate' && current.backTo !== null) {
      const target = steps[current.backTo - 1];
      if (target !== undefined) actions.push({ kind: 'back', target, pass: false, column: columnOf(target, steps) });
    }
  }
  // 첫 단계에서는 시작을 취소해 할 일로 되돌릴 수 있다.
  if (stepPosition === 1 && task.canEdit) actions.push({ kind: 'unstart', target: null, pass: false, column: 'todo' });
  return actions;
}

export type StepState = 'done' | 'now' | 'next';

/** 단계마다 끝났는지, 지금인지, 아직인지. */
export function stepStates(task: Pick<TaskCard, 'status' | 'steps' | 'stepPosition'>): StepState[] {
  return task.steps.map((_step, index) => {
    if (task.status === 'done') return 'done';
    if (task.stepPosition === null) return 'next';
    if (index + 1 < task.stepPosition) return 'done';
    return index + 1 === task.stepPosition && task.status !== 'canceled' ? 'now' : 'next';
  });
}

/** 칸반 카드에 보이는 세 단계(이전, 현재, 다음). 흐름도에서 잘라 온다. */
export function trackOf(task: Pick<TaskCard, 'status' | 'steps' | 'stepPosition'>): Array<{ step: Step; state: StepState }> {
  const states = stepStates(task);
  const at = task.status === 'done' ? task.steps.length - 1 : (task.stepPosition ?? 1) - 1;
  const start = Math.max(0, Math.min(at - 1, task.steps.length - 3));
  return task.steps.slice(start, start + 3).map((step, index) => ({ step, state: states[start + index] ?? 'next' }));
}

/** 그 시간대의 오늘 날짜(YYYY-MM-DD). 시간대를 알 수 없으면 UTC로 구한다. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const format = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try {
    return format(timeZone);
  } catch {
    return format('UTC');
  }
}

/** 마감일을 며칠 넘겼는지. 넘기지 않았거나 마감이 없으면 0. */
export function daysLate(due: string | null, today: string): number {
  if (due === null) return 0;
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, days);
}
