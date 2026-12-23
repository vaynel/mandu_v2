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

export function navigate(path: string): void {
  if (path !== window.location.pathname) window.history.pushState(null, '', path);
  for (const listener of listeners) listener();
  window.scrollTo(0, 0);
}

/** 같은 화면 안에서 이동하는 링크의 클릭 처리. 새 탭으로 여는 동작은 그대로 둔다. */
export function onLinkClick(event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void; currentTarget: { pathname: string } }): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.pathname);
}

/** 프로젝트 안의 화면. 왼쪽 메뉴의 항목과 그 아래 보기에 대응한다. */
export type ProjectView = 'board' | 'list' | 'dashboard' | 'team' | 'wiki' | 'settings' | 'members';
export type Route =
  | { page: 'projects' }
  | { page: 'settings' }
  | { page: 'decisions' }
  | { page: 'search' }
  | { page: 'project'; id: string; view: ProjectView }
  | { page: 'task'; id: string; taskId: string }
  | { page: 'not-found' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SECTIONS = new Set(['list', 'dashboard', 'team', 'wiki', 'settings']);

export function matchRoute(path: string): Route {
  if (path === '/' || path === '/projects') return { page: 'projects' };
  if (path === '/settings' || path === '/decisions' || path === '/search') return { page: path.slice(1) as 'settings' | 'decisions' | 'search' };
  const [, root, project, section, item, ...rest] = path.replace(/\/+$/, '').split('/');
  if (root !== 'projects' || project === undefined || !UUID.test(project) || rest.length > 0) return { page: 'not-found' };
  if (section === undefined) return { page: 'project', id: project, view: 'board' };
  if (item === undefined && SECTIONS.has(section)) return { page: 'project', id: project, view: section as ProjectView };
  if (section === 'settings' && item === 'members') return { page: 'project', id: project, view: 'members' };
  if (section === 'tasks' && item !== undefined && UUID.test(item)) return { page: 'task', id: project, taskId: item };
  return { page: 'not-found' };
}

/** 왼쪽 메뉴에서 지금 화면이 속한 항목. */
export type NavItem = 'dashboard' | 'tasks' | 'team' | 'wiki' | 'settings';

export function navItemOf(route: Route): NavItem | null {
  if (route.page === 'task') return 'tasks';
  if (route.page !== 'project') return null;
  if (route.view === 'board' || route.view === 'list') return 'tasks';
  return route.view === 'members' ? 'settings' : route.view;
}
