import { useSyncExternalStore } from 'react';

/* 화면이 몇 개뿐이라 주소 처리만 직접 한다. 화면이 늘면 라우터 라이브러리로 바꾼다. */

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

/** 주소의 ?뒤 부분. 업무의 검색어와 필터를 여기에 둔다. */
export function useSearch(): string {
  return useSyncExternalStore(subscribe, () => window.location.search);
}

/** 화면을 옮긴다. 경로가 같고 ?뒤만 바뀌면 방문 기록을 늘리지 않고 주소만 바꾼다(글자를 칠 때마다 쌓이지 않게). */
export function navigate(to: string): void {
  const next = new URL(to, window.location.origin);
  const samePath = next.pathname === window.location.pathname;
  if (samePath && next.search === window.location.search) return;
  if (samePath) window.history.replaceState(null, '', `${next.pathname}${next.search}`);
  else window.history.pushState(null, '', `${next.pathname}${next.search}`);
  for (const listener of listeners) listener();
  if (!samePath) window.scrollTo(0, 0);
}

/** 같은 화면 안에서 이동하는 링크의 클릭 처리. 새 탭으로 여는 동작은 그대로 둔다. */
export function onLinkClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault(): void;
  currentTarget: { pathname: string; search: string };
}): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(`${event.currentTarget.pathname}${event.currentTarget.search}`);
}

/** 프로젝트 안의 화면. 왼쪽 메뉴의 항목과 그 아래 보기에 대응한다. */
export type ProjectView = 'board' | 'list' | 'calendar' | 'dashboard' | 'team' | 'wiki' | 'settings' | 'members' | 'account';
export type Route =
  | { page: 'projects' }
  | { page: 'settings' }
  | { page: 'decisions' }
  | { page: 'decision'; id: string }
  | { page: 'search' }
  | { page: 'guide' }
  | { page: 'project'; id: string; view: ProjectView }
  | { page: 'task'; id: string; taskId: string }
  /** 문서 화면. project가 null이면 내 공통 규칙이다. */
  | { page: 'document'; project: string | null; id: string; edit: boolean }
  | { page: 'document-new'; project: string | null }
  | { page: 'document-request'; id: string }
  | { page: 'not-found' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SECTIONS = new Set(['list', 'calendar', 'dashboard', 'team', 'wiki', 'settings']);

export function matchRoute(path: string): Route {
  if (path === '/' || path === '/projects') return { page: 'projects' };
  if (path === '/settings' || path === '/decisions' || path === '/search') return { page: path.slice(1) as 'settings' | 'decisions' | 'search' };
  if (path === '/guide') return { page: 'guide' };
  const [, root, project, section, item, ...rest] = path.replace(/\/+$/, '').split('/');
  if (root === 'decisions' && project !== undefined && UUID.test(project) && section === undefined) return { page: 'decision', id: project };
  if (root === 'document-requests' && project !== undefined && UUID.test(project) && section === undefined) return { page: 'document-request', id: project };
  // 내 공통 규칙은 프로젝트 밖(/settings/rules)에 있다.
  if (root === 'settings' && project === 'rules' && rest.length === 0) return documentRoute(null, section, item);
  if (root === 'projects' && project !== undefined && UUID.test(project) && section === 'wiki' && item !== undefined && rest.length <= 1) return documentRoute(project, item, rest[0]);
  if (root !== 'projects' || project === undefined || !UUID.test(project) || rest.length > 0) return { page: 'not-found' };
  if (section === undefined) return { page: 'project', id: project, view: 'board' };
  if (item === undefined && SECTIONS.has(section)) return { page: 'project', id: project, view: section as ProjectView };
  if (section === 'settings' && (item === 'members' || item === 'account')) return { page: 'project', id: project, view: item };
  if (section === 'tasks' && item !== undefined && UUID.test(item)) return { page: 'task', id: project, taskId: item };
  return { page: 'not-found' };
}

function documentRoute(project: string | null, id: string | undefined, action: string | undefined): Route {
  if (id === 'new' && action === undefined) return { page: 'document-new', project };
  if (id !== undefined && UUID.test(id) && (action === undefined || action === 'edit')) return { page: 'document', project, id, edit: action === 'edit' };
  return { page: 'not-found' };
}

/** 왼쪽 메뉴에서 지금 화면이 속한 항목. */
export type NavItem = 'dashboard' | 'tasks' | 'team' | 'wiki' | 'settings';

export function navItemOf(route: Route): NavItem | null {
  if (route.page === 'task') return 'tasks';
  if ((route.page === 'document' || route.page === 'document-new') && route.project !== null) return 'wiki';
  if (route.page !== 'project') return null;
  if (route.view === 'board' || route.view === 'list' || route.view === 'calendar') return 'tasks';
  return route.view === 'members' || route.view === 'account' ? 'settings' : route.view;
}
