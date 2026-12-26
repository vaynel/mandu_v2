import { describe, expect, it } from 'vitest';
import { matchRoute, navItemOf } from '../src/lib/router.js';

const P = '0191d139-f023-715c-8f17-a68a9b07b5cf';
const T = 'fe431fa2-e131-4dc2-8aa6-a3a31d535d8d';

describe('matchRoute', () => {
  it('첫 주소와 /projects는 프로젝트 목록이다', () => {
    expect(matchRoute('/')).toEqual({ page: 'projects' });
    expect(matchRoute('/projects')).toEqual({ page: 'projects' });
  });

  it('프로젝트 주소는 업무 칸반으로 열리고, 왼쪽 메뉴의 항목마다 주소가 있다', () => {
    expect(matchRoute(`/projects/${P}`)).toEqual({ page: 'project', id: P, view: 'board' });
    expect(matchRoute(`/projects/${P}/`)).toEqual({ page: 'project', id: P, view: 'board' });
    for (const view of ['list', 'calendar', 'dashboard', 'team', 'wiki', 'settings'] as const) {
      expect(matchRoute(`/projects/${P}/${view}`)).toEqual({ page: 'project', id: P, view });
    }
    expect(matchRoute(`/projects/${P}/settings/members`)).toEqual({ page: 'project', id: P, view: 'members' });
    expect(matchRoute(`/projects/${P}/settings/account`)).toEqual({ page: 'project', id: P, view: 'account' });
  });

  it('상단의 내 결정함, 검색과 내 설정은 프로젝트 밖의 주소다', () => {
    expect(matchRoute('/decisions')).toEqual({ page: 'decisions' });
    expect(matchRoute('/decisions/3f0e8a52-1b7c-4d5e-9f60-718293a4b5c6')).toEqual({ page: 'decision', id: '3f0e8a52-1b7c-4d5e-9f60-718293a4b5c6' });
    for (const path of ['/decisions/1', '/decisions/3f0e8a52-1b7c-4d5e-9f60-718293a4b5c6/answer']) expect(matchRoute(path)).toEqual({ page: 'not-found' });
    expect(matchRoute('/search')).toEqual({ page: 'search' });
    expect(matchRoute('/settings')).toEqual({ page: 'settings' });
  });

  it('문서는 프로젝트의 Wiki 아래에, 공통 규칙은 내 설정 아래에, 변경 요청은 프로젝트 밖에 있다', () => {
    expect(matchRoute(`/projects/${P}/wiki/${T}`)).toEqual({ page: 'document', project: P, id: T, edit: false });
    expect(matchRoute(`/projects/${P}/wiki/${T}/edit`)).toEqual({ page: 'document', project: P, id: T, edit: true });
    expect(matchRoute(`/projects/${P}/wiki/new`)).toEqual({ page: 'document-new', project: P });
    expect(matchRoute(`/settings/rules/${T}/edit`)).toEqual({ page: 'document', project: null, id: T, edit: true });
    expect(matchRoute('/settings/rules/new')).toEqual({ page: 'document-new', project: null });
    expect(matchRoute(`/document-requests/${T}`)).toEqual({ page: 'document-request', id: T });
    expect(navItemOf(matchRoute(`/projects/${P}/wiki/${T}`))).toBe('wiki');
    expect(navItemOf(matchRoute(`/settings/rules/${T}`))).toBeNull();
    for (const path of ['/settings/rules', '/settings/other', '/document-requests/1', `/projects/${P}/wiki/x`, `/projects/${P}/wiki/${T}/remove`, `/projects/${P}/wiki/${T}/edit/more`, `/settings/rules/${T}/edit/more`]) {
      expect(matchRoute(path), path).toEqual({ page: 'not-found' });
    }
  });

  it('디자인 가이드의 견본 화면은 프로젝트 밖의 주소다', () => {
    expect(matchRoute('/guide')).toEqual({ page: 'guide' });
  });

  it('화면마다 왼쪽 메뉴의 어느 항목에 속하는지 정해진다', () => {
    expect(navItemOf(matchRoute(`/projects/${P}`))).toBe('tasks');
    expect(navItemOf(matchRoute(`/projects/${P}/list`))).toBe('tasks');
    expect(navItemOf(matchRoute(`/projects/${P}/calendar`))).toBe('tasks');
    expect(navItemOf(matchRoute(`/projects/${P}/settings/account`))).toBe('settings');
    expect(navItemOf(matchRoute(`/projects/${P}/tasks/${T}`))).toBe('tasks');
    expect(navItemOf(matchRoute(`/projects/${P}/dashboard`))).toBe('dashboard');
    expect(navItemOf(matchRoute(`/projects/${P}/settings/members`))).toBe('settings');
    expect(navItemOf(matchRoute('/decisions'))).toBeNull();
    expect(navItemOf(matchRoute('/'))).toBeNull();
  });

  it('업무 주소는 프로젝트와 업무를 함께 가리킨다', () => {
    expect(matchRoute(`/projects/${P}/tasks/${T}`)).toEqual({ page: 'task', id: P, taskId: T });
  });

  it.each(['/nowhere', '/projects/not-a-uuid', `/projects/${P}/unknown`, `/projects/${P}/tasks`, `/projects/${P}/tasks/x`, `/projects/${P}/tasks/${T}/more`, `/projects/${P}/list/extra`, `/projects/${P}/members`, `/projects/${P}/settings/unknown`])(
    '%s는 없는 주소다',
    (path) => {
      expect(matchRoute(path)).toEqual({ page: 'not-found' });
    },
  );
});
