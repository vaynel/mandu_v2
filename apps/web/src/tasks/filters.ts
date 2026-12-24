import type { Priority, TaskCard } from '../lib/api.js';
import { daysLate } from './rules.js';

/* 업무의 검색어와 필터. 주소(?q=…&owner=…)에 담아 두어 보기를 바꾸거나 새로 고쳐도 유지되고,
   다른 프로젝트로 가면 주소가 바뀌면서 함께 지워진다. */

export type DueFilter = '' | 'late' | 'today' | 'week' | 'none';

export interface Filters {
  /** 제목에서 찾을 말. */
  q: string;
  /** '' 전체, 'me' 내가 맡은 것, 'none' 미배정, 그 밖에는 계정 코드. */
  owner: string;
  priority: Priority | '';
  due: DueFilter;
  /** 볼 상태. 비어 있으면 전체. 여러 개를 고를 수 있다. */
  status: StatusFilter[];
}

export type StatusFilter = 'todo' | 'active' | 'review' | 'done';
export const STATUSES: StatusFilter[] = ['todo', 'active', 'review', 'done'];
/** 끝난 지 이 날수가 지난 업무는 기본으로 접어 둔다. */
export const RECENT_DONE_DAYS = 7;

export const EMPTY: Filters = { q: '', owner: '', priority: '', due: '', status: [] };

const PRIORITIES = new Set(['urgent', 'high', 'normal', 'low']);
const DUES = new Set(['late', 'today', 'week', 'none']);

export function parseFilters(search: string): Filters {
  const params = new URLSearchParams(search);
  const priority = params.get('priority') ?? '';
  const due = params.get('due') ?? '';
  return {
    q: (params.get('q') ?? '').trim(),
    owner: (params.get('owner') ?? '').trim(),
    priority: PRIORITIES.has(priority) ? (priority as Priority) : '',
    due: DUES.has(due) ? (due as DueFilter) : '',
    // 정해진 순서로 정리해 두어 같은 선택이 같은 주소가 되게 한다.
    status: STATUSES.filter((status) => (params.get('status') ?? '').split(',').includes(status)),
  };
}

/**
 * 좁은 화면의 칸반에서 고른 상태(?col=review). 필터가 아니라 어느 열을 보고 있는지이므로 따로 둔다.
 * 주소에 없거나 모르는 값이면 ''이고, 그때는 화면이 기본 상태를 고른다.
 */
export function parseColumn(search: string): StatusFilter | '' {
  const column = new URLSearchParams(search).get('col') ?? '';
  return STATUSES.find((status) => status === column) ?? '';
}

/**
 * 좁은 화면의 칸반에서 보여 줄 상태. 주소에서 고른 것이 지금 보이는 열이면 그것이고,
 * 고르지 않았으면 진행 중에 업무가 있을 때 진행 중, 없으면 첫 열(할 일)이다.
 */
export function shownColumn(picked: StatusFilter | '', columns: StatusFilter[], count: (status: StatusFilter) => number): StatusFilter {
  if (picked !== '' && columns.includes(picked)) return picked;
  if (columns.includes('active') && count('active') > 0) return 'active';
  return columns[0] ?? 'todo';
}

/** 필터를 주소의 ?뒤로 바꾼다. column은 좁은 화면의 칸반에서 고른 상태이며 필터를 바꿔도 따라간다. */
export function toSearch(filters: Filters, column: StatusFilter | '' = ''): string {
  const params = new URLSearchParams();
  if (filters.q.trim() !== '') params.set('q', filters.q.trim());
  if (filters.owner !== '') params.set('owner', filters.owner);
  if (filters.priority !== '') params.set('priority', filters.priority);
  if (filters.due !== '') params.set('due', filters.due);
  if (filters.status.length > 0) params.set('status', STATUSES.filter((status) => filters.status.includes(status)).join(','));
  if (column !== '') params.set('col', column);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** 필터 창에서 켠 필터의 수. 검색어는 창 밖의 입력란에 따로 보이므로 세지 않는다. */
export function pickedCount(filters: Filters): number {
  return activeCount({ ...filters, q: '' });
}

export function activeCount(filters: Filters): number {
  return [filters.q.trim(), filters.owner, filters.priority, filters.due].filter((value) => value !== '').length + (filters.status.length > 0 ? 1 : 0);
}

function daysUntil(due: string, today: string): number {
  return Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function matchTask(task: TaskCard, filters: Filters, context: { today: string; me: string }): boolean {
  const title = task.title.toLowerCase();
  for (const word of filters.q.toLowerCase().split(/\s+/)) {
    if (word !== '' && !title.includes(word)) return false;
  }
  if (filters.owner === 'me' && task.owner?.id !== context.me) return false;
  if (filters.owner === 'none' && task.owner !== null) return false;
  if (filters.owner !== '' && filters.owner !== 'me' && filters.owner !== 'none' && task.owner?.id !== filters.owner) return false;
  if (filters.priority !== '' && task.priority !== filters.priority) return false;
  if (filters.status.length > 0 && !filters.status.includes(task.status as StatusFilter)) return false;

  const open = task.status !== 'done' && task.status !== 'canceled';
  switch (filters.due) {
    case 'late':
      return open && daysLate(task.due, context.today) > 0;
    case 'today':
      return task.due === context.today;
    case 'week':
      // 오늘부터 7일 안에 마감인 것.
      return task.due !== null && daysUntil(task.due, context.today) >= 0 && daysUntil(task.due, context.today) < 7;
    case 'none':
      return task.due === null;
    default:
      return true;
  }
}

/** 끝난 지 오래된 업무인지. 완료 열은 기본으로 최근 것만 보여 주고 나머지는 접어 둔다. */
export function isOldDone(task: TaskCard, today: string): boolean {
  if (task.status !== 'done' || task.closedAt === null) return false;
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${task.closedAt.slice(0, 10)}T00:00:00Z`)) / 86_400_000;
  return days >= RECENT_DONE_DAYS;
}
