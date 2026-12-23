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
}

export const EMPTY: Filters = { q: '', owner: '', priority: '', due: '' };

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
  };
}

export function toSearch(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.q.trim() !== '') params.set('q', filters.q.trim());
  if (filters.owner !== '') params.set('owner', filters.owner);
  if (filters.priority !== '') params.set('priority', filters.priority);
  if (filters.due !== '') params.set('due', filters.due);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

export function activeCount(filters: Filters): number {
  return [filters.q.trim(), filters.owner, filters.priority, filters.due].filter((value) => value !== '').length;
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
