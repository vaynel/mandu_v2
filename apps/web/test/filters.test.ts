import { describe, expect, it } from 'vitest';
import type { TaskCard } from '../src/lib/api.js';
import { activeCount, EMPTY, isOldDone, matchTask, parseColumn, parseFilters, pickedCount, shownColumn, STATUSES, toSearch } from '../src/tasks/filters.js';

const ME = 'me-id';
const task = (over: Partial<TaskCard> = {}): TaskCard => ({
  id: 't1',
  title: '초대 만료 정책 변경',
  status: 'todo',
  priority: 'normal',
  owner: null,
  start: null,
  due: null,
  parentId: null,
  reviewRequired: false,
  docsRequired: false,
  version: 1,
  canEdit: true,
  canAdvance: true,
  closedAt: null,
  steps: [],
  stepPosition: null,
  flowLocked: 0,
  waitingOn: 0,
  onHold: false,
  openRequests: 0, decisionPending: false,
  subtasks: { total: 0, open: 0 },
  ...over,
});
const context = { today: '2026-12-23', me: ME };
const match = (over: Partial<TaskCard>, search: string) => matchTask(task(over), parseFilters(search), context);

describe('parseFilters와 toSearch', () => {
  it('주소의 값을 읽고, 모르는 값은 버린다', () => {
    expect(parseFilters('?q=%EC%B4%88%EB%8C%80&owner=me&priority=high&due=late')).toEqual({ q: '초대', owner: 'me', priority: 'high', due: 'late', status: [] });
    expect(parseFilters('?priority=asap&due=someday&owner=')).toEqual(EMPTY);
    expect(parseFilters('')).toEqual(EMPTY);
  });

  it('비어 있는 항목은 주소에 남기지 않는다', () => {
    expect(toSearch(EMPTY)).toBe('');
    expect(toSearch({ ...EMPTY, q: '  ' })).toBe('');
    expect(toSearch({ q: '초대 만료', owner: 'none', priority: '', due: 'week', status: [] })).toBe('?q=%EC%B4%88%EB%8C%80+%EB%A7%8C%EB%A3%8C&owner=none&due=week');
  });

  it('주소로 바꿨다가 다시 읽어도 같다', () => {
    const filters = { q: 'CI & 배포', owner: '0191d139-f023-715c-8f17-a68a9b07b5cf', priority: 'urgent' as const, due: 'today' as const, status: ['active' as const, 'review' as const] };
    expect(parseFilters(toSearch(filters))).toEqual(filters);
  });

  it('켜진 필터 수를 센다', () => {
    expect(activeCount(EMPTY)).toBe(0);
    expect(activeCount({ q: '초대', owner: 'me', priority: '', due: '', status: [] })).toBe(2);
  });
});

describe('matchTask', () => {
  it('필터가 없으면 모두 보인다', () => {
    expect(match({}, '')).toBe(true);
  });

  it('검색어는 제목에서 대소문자와 앞뒤 공백을 가리지 않고 찾는다', () => {
    expect(match({ title: 'GitHub에 올려 CI 확인' }, '?q=github')).toBe(true);
    expect(match({ title: 'GitHub에 올려 CI 확인' }, '?q=%20ci%20')).toBe(true);
    expect(match({ title: '달력 보기' }, '?q=github')).toBe(false);
  });

  it('여러 낱말은 모두 들어 있어야 한다', () => {
    expect(match({ title: '초대 만료 정책 변경' }, '?q=정책+초대')).toBe(true);
    expect(match({ title: '초대 만료 정책 변경' }, '?q=정책+달력')).toBe(false);
  });

  it('담당자: 나, 미배정, 특정 사람', () => {
    const mine = { owner: { id: ME, displayName: '나', kind: 'human' as const } };
    const theirs = { owner: { id: 'other', displayName: '남', kind: 'human' as const } };
    expect(match(mine, '?owner=me')).toBe(true);
    expect(match(theirs, '?owner=me')).toBe(false);
    expect(match({}, '?owner=me')).toBe(false);
    expect(match({}, '?owner=none')).toBe(true);
    expect(match(mine, '?owner=none')).toBe(false);
    expect(match(theirs, '?owner=other')).toBe(true);
    expect(match(mine, '?owner=other')).toBe(false);
  });

  it('우선순위', () => {
    expect(match({ priority: 'high' }, '?priority=high')).toBe(true);
    expect(match({ priority: 'normal' }, '?priority=high')).toBe(false);
  });

  it('마감: 지연은 끝나지 않은 업무만, 오늘, 7일 안, 마감 없음', () => {
    expect(match({ due: '2026-12-22' }, '?due=late')).toBe(true);
    expect(match({ due: '2026-12-22', status: 'done' }, '?due=late')).toBe(false);
    expect(match({ due: '2026-12-23' }, '?due=late')).toBe(false);
    expect(match({ due: '2026-12-23' }, '?due=today')).toBe(true);
    expect(match({ due: '2026-12-24' }, '?due=today')).toBe(false);
    expect(match({ due: '2026-12-29' }, '?due=week')).toBe(true);
    expect(match({ due: '2026-12-30' }, '?due=week')).toBe(false);
    expect(match({ due: '2026-12-22' }, '?due=week')).toBe(false);
    expect(match({}, '?due=none')).toBe(true);
    expect(match({ due: '2026-12-25' }, '?due=none')).toBe(false);
    expect(match({}, '?due=week')).toBe(false);
  });

  it('여러 필터는 모두 맞아야 한다', () => {
    expect(match({ priority: 'high', due: '2026-12-23' }, '?priority=high&due=today&q=초대')).toBe(true);
    expect(match({ priority: 'high', due: '2026-12-24' }, '?priority=high&due=today')).toBe(false);
  });
});

describe('상태 필터와 완료 접기', () => {
  it('상태는 여러 개를 고를 수 있고 주소에는 정해진 순서로 남는다', () => {
    const filters = parseFilters('?status=done,todo,nope');
    expect(filters.status).toEqual(['todo', 'done']);
    expect(toSearch(filters)).toBe('?status=todo%2Cdone');
    expect(activeCount(filters)).toBe(1);
    expect(match({ status: 'todo' }, '?status=todo,done')).toBe(true);
    expect(match({ status: 'active' }, '?status=todo,done')).toBe(false);
    expect(match({ status: 'active' }, '')).toBe(true);
  });

  it('끝난 지 7일이 지난 업무만 오래된 완료로 본다', () => {
    const done = (closedAt: string | null) => task({ status: 'done', closedAt });
    expect(isOldDone(done('2026-12-23T01:00:00Z'), '2026-12-23')).toBe(false);
    expect(isOldDone(done('2026-12-17T23:00:00Z'), '2026-12-23')).toBe(false);
    expect(isOldDone(done('2026-12-16T09:00:00Z'), '2026-12-23')).toBe(true);
    // 끝나지 않은 업무와 끝난 시각이 없는 업무는 접지 않는다.
    expect(isOldDone(task({ status: 'todo', closedAt: null }), '2026-12-23')).toBe(false);
    expect(isOldDone(done(null), '2026-12-23')).toBe(false);
  });
});

describe('좁은 화면의 칸반에서 고른 상태', () => {
  it('주소의 col에서 읽고, 모르는 값은 버린다', () => {
    expect(parseColumn('?col=review')).toBe('review');
    expect(parseColumn('?col=canceled')).toBe('');
    expect(parseColumn('?q=a')).toBe('');
  });

  it('필터를 바꿔도 고른 상태는 주소에 남고, 필터로 읽히지 않는다', () => {
    expect(toSearch({ ...EMPTY, owner: 'me' }, 'done')).toBe('?owner=me&col=done');
    expect(toSearch(EMPTY, 'todo')).toBe('?col=todo');
    expect(parseFilters('?owner=me&col=done')).toEqual({ ...EMPTY, owner: 'me' });
  });

  it('고르지 않았으면 진행 중에 업무가 있을 때 진행 중, 없으면 할 일이다', () => {
    const counts = (active: number) => (status: string) => (status === 'active' ? active : 1);
    expect(shownColumn('', STATUSES, counts(2))).toBe('active');
    expect(shownColumn('', STATUSES, counts(0))).toBe('todo');
    expect(shownColumn('done', STATUSES, counts(2))).toBe('done');
  });

  it('고른 상태가 상태 필터로 가려졌으면 보이는 열 가운데서 고른다', () => {
    expect(shownColumn('todo', ['review', 'done'], () => 1)).toBe('review');
    expect(shownColumn('', ['todo', 'active'], () => 1)).toBe('active');
  });

  it('필터 단추의 수는 검색어를 세지 않는다', () => {
    const filters = parseFilters('?q=a&owner=me&status=todo,done');
    expect(activeCount(filters)).toBe(3);
    expect(pickedCount(filters)).toBe(2);
  });
});
