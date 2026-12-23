import type { TaskStatus } from '../lib/api.js';

type Movable = Exclude<TaskStatus, 'canceled'>;

/**
 * 지금 상태에서 사람이 고를 수 있는 다음 상태. 서버가 같은 규칙으로 다시 확인한다.
 * 완료·취소한 업무는 다시 열기로만 되돌린다.
 */
export function moves(task: { status: TaskStatus; reviewRequired: boolean }): Movable[] {
  switch (task.status) {
    case 'todo':
      return ['active'];
    case 'active':
      return task.reviewRequired ? ['todo', 'review'] : ['todo', 'review', 'done'];
    case 'review':
      return ['active', 'done'];
    default:
      return [];
  }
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

export const COLUMNS: Movable[] = ['todo', 'active', 'review', 'done'];
