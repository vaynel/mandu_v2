import { describe, expect, it } from 'vitest';
import { matchRoute } from '../src/lib/router.js';

const P = '0191d139-f023-715c-8f17-a68a9b07b5cf';
const T = 'fe431fa2-e131-4dc2-8aa6-a3a31d535d8d';

describe('matchRoute', () => {
  it('첫 주소와 /projects는 프로젝트 목록이다', () => {
    expect(matchRoute('/')).toEqual({ page: 'projects' });
    expect(matchRoute('/projects')).toEqual({ page: 'projects' });
    expect(matchRoute('/settings')).toEqual({ page: 'settings' });
  });

  it('프로젝트 주소는 칸반으로 열리고 목록과 구성원은 따로 연다', () => {
    expect(matchRoute(`/projects/${P}`)).toEqual({ page: 'project', id: P, view: 'board' });
    expect(matchRoute(`/projects/${P}/`)).toEqual({ page: 'project', id: P, view: 'board' });
    expect(matchRoute(`/projects/${P}/list`)).toEqual({ page: 'project', id: P, view: 'list' });
    expect(matchRoute(`/projects/${P}/members`)).toEqual({ page: 'project', id: P, view: 'members' });
  });

  it('업무 주소는 프로젝트와 업무를 함께 가리킨다', () => {
    expect(matchRoute(`/projects/${P}/tasks/${T}`)).toEqual({ page: 'task', id: P, taskId: T });
  });

  it.each(['/nowhere', '/projects/not-a-uuid', `/projects/${P}/unknown`, `/projects/${P}/tasks`, `/projects/${P}/tasks/x`, `/projects/${P}/tasks/${T}/more`, `/projects/${P}/list/extra`])(
    '%s는 없는 주소다',
    (path) => {
      expect(matchRoute(path)).toEqual({ page: 'not-found' });
    },
  );
});
