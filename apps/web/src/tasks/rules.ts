import type { Kind, Step, TaskCard, TaskRevision, TaskStatus } from '../lib/api.js';

export type Movable = Exclude<TaskStatus, 'canceled'>;
/** 끌어 옮길 때 싣는 자료의 형식. 다른 곳에서 끌어온 글자가 업무 번호로 읽히지 않게 따로 둔다. */
export const TASK_DRAG = 'application/x-mandu-task';
export const COLUMNS: Movable[] = ['todo', 'active', 'review', 'done'];

type Flowing = Pick<TaskCard, 'status' | 'steps' | 'stepPosition' | 'canEdit' | 'canAdvance'> & Partial<Pick<TaskCard, 'flowLocked' | 'subtasks' | 'waitingOn' | 'onHold' | 'decisionPending'>>;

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
    // 작업이 멈춘 결정 요청의 답을 기다리면 판단 단계로 넘기거나 완료할 수 없다.
    const undecided = task.decisionPending === true && (next === undefined || next.shape === 'gate');
    if (!undecided && (next !== undefined || (task.subtasks?.open ?? 0) === 0)) {
      actions.push({ kind: 'next', target: next ?? null, pass: current.shape === 'gate', column: columnOf(next, steps) });
    }
    if (current.shape === 'gate' && current.backTo !== null) {
      const target = steps[current.backTo - 1];
      if (target !== undefined) actions.push({ kind: 'back', target, pass: false, column: columnOf(target, steps) });
    }
  }
  // 첫 단계에서는 시작을 취소해 할 일로 되돌릴 수 있다.
  if (stepPosition === 1 && (task.flowLocked ?? 1) <= 1 && task.canEdit) actions.push({ kind: 'unstart', target: null, pass: false, column: 'todo' });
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

/** 이력에 남은 단계. 이름표와 적어 둔 이름만 가진다. */
export type StepRef = Pick<Step, 'key' | 'label'>;

/**
 * 한 단계를 떠난 기록 하나. next는 작업 단계를 다음으로 넘긴 것, pass는 판단 단계를 통과시킨 것,
 * back은 판단 단계에서 수정 요청이나 반려로 앞 단계로 돌려보낸 것, reset은 시작을 취소하거나 다시 열어 시작 전으로 돌아간 것이다.
 */
export interface StepMove {
  kind: 'next' | 'pass' | 'back' | 'reset';
  /** 넘긴 사람. 알 수 없으면 null. */
  by: string | null;
  /** 넘긴 쪽이 사람인지 AI 팀원인지. */
  byKind: Kind | null;
  /** AI 팀원이 넘겼으면 그 요청을 보낸 서버의 이름. */
  device: string | null;
  at: string;
  version: number;
  /** 옮겨 간 단계. 완료했거나 시작 전으로 돌아갔으면 null. */
  to: StepRef | null;
}

export interface StepRecord {
  /** 이 단계를 떠난 기록. 최근 것부터. */
  moves: StepMove[];
  /** 이 단계에 가장 최근에 들어온 시각. 기록이 없으면 null. */
  arrivedAt: string | null;
}

function stepRef(value: unknown): StepRef | null {
  if (typeof value !== 'object' || value === null) return null;
  const { key, label } = value as { key?: unknown; label?: unknown };
  return typeof key === 'string' ? { key, label: typeof label === 'string' ? label : key } : null;
}

/** 다시 연 업무에서는 같은 단계의 이름도 달라질 수 있다. 검수 직전과 직후의 이동 기록에 남은 이름을 쓴다. */
export function inspectionStep(history: TaskRevision[], inspection: { step: string; at: string }): StepRef | null {
  const at = Date.parse(inspection.at);
  let departed: StepRef | null = null;
  for (const revision of history) {
    const change = revision.changes.step;
    if (!change) continue;
    const time = Date.parse(revision.at);
    if (time >= at) departed = stepRef(change.from);
    if (time <= at) {
      const arrived = stepRef(change.to);
      if (arrived?.key === inspection.step) return arrived;
      break;
    }
  }
  return departed?.key === inspection.step ? departed : null;
}

/**
 * 수정 이력(최근 것부터)에서 단계 이동만 가려내 단계마다 모은다. 돌려준 배열은 steps와 순서가 같다.
 * 누가 언제 그 단계를 넘겼는지, 판단 단계에서 통과했는지 돌려보냈는지를 여기서 안다.
 */
export function stepRecords(steps: Step[], history: TaskRevision[]): StepRecord[] {
  const records: StepRecord[] = steps.map(() => ({ moves: [], arrivedAt: null }));
  const indexOf = new Map(steps.map((step, index) => [step.key, index]));
  for (const revision of history) {
    const change = revision.changes.step;
    if (change === undefined) {
      // 마지막 단계를 넘겨 완료하면 단계는 그대로이고 상태만 완료로 바뀐다. 마지막 단계를 넘긴 기록이다.
      const last = steps.length - 1;
      if (revision.changes.status?.to === 'done' && last >= 0) {
        records[last]!.moves.push({ kind: steps[last]!.shape === 'gate' ? 'pass' : 'next', by: revision.by, byKind: revision.byKind, device: revision.device ?? null, at: revision.at, version: revision.version, to: null });
      }
      continue;
    }
    const from = stepRef(change.from);
    const to = stepRef(change.to);
    const toIndex = to === null ? undefined : indexOf.get(to.key);
    if (toIndex !== undefined) records[toIndex]!.arrivedAt ??= revision.at;
    const fromIndex = from === null ? undefined : indexOf.get(from.key);
    // 흐름이 바뀌어 지금 흐름에 없는 단계의 기록은 붙일 곳이 없다.
    if (fromIndex === undefined || (to !== null && toIndex === undefined)) continue;
    const forward = to === null ? revision.changes.status?.to === 'done' : toIndex! > fromIndex;
    const kind = to === null && !forward ? 'reset' : !forward ? 'back' : steps[fromIndex]!.shape === 'gate' ? 'pass' : 'next';
    records[fromIndex]!.moves.push({ kind, by: revision.by, byKind: revision.byKind, device: revision.device ?? null, at: revision.at, version: revision.version, to });
  }
  return records;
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
