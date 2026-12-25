import { Bell, BookOpen, Inbox, LayoutDashboard, List, Search, Settings as SettingsIcon, SquareKanban, UsersRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { api, type Me } from './lib/api.js';
import { useDecisionCount } from './lib/decisions.js';
import { useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import type { MessageKey } from './lib/messages.js';
import { shapeOf } from './lib/people.js';
import { type NavItem, onLinkClick, usePath } from './lib/router.js';
import { AppFrame, FrameLink, FrameSearch } from './ui/AppFrame.js';
import { Avatar } from './ui/Avatar.js';
import { Brand } from './ui/Brand.js';
import { NavTree } from './ui/NavTree.js';
import { Popover } from './ui/Popover.js';

const ITEMS: Array<{ id: NavItem; label: MessageKey; icon: typeof List; path: string }> = [
  { id: 'dashboard', label: 'nav.dashboard', icon: LayoutDashboard, path: '/dashboard' },
  { id: 'tasks', label: 'nav.tasks', icon: SquareKanban, path: '' },
  { id: 'team', label: 'nav.team', icon: UsersRound, path: '/team' },
  { id: 'wiki', label: 'nav.wiki', icon: BookOpen, path: '/wiki' },
  { id: 'settings', label: 'nav.settings', icon: SettingsIcon, path: '/settings' },
];

/**
 * 로그인한 뒤 모든 화면이 쓰는 틀. 위에는 검색, 내 결정함, 알림과 내 계정이 있고
 * 왼쪽에는 참여 중인 프로젝트가 모두 나오며 프로젝트마다 같은 메뉴를 펼친다.
 */
export function AppShell({
  me,
  projectId,
  active,
  top,
  reloadKey = '',
  children,
}: {
  me: Me;
  /** 지금 보고 있는 프로젝트. 프로젝트 밖의 화면(내 결정함, 검색)이면 null. */
  projectId: string | null;
  active: NavItem | null;
  top: 'decisions' | 'search' | 'settings' | null;
  /** 값이 바뀌면 왼쪽의 프로젝트 목록을 다시 읽는다. */
  reloadKey?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  // 새로 만들거나 초대받은 프로젝트로 들어오면 목록을 다시 읽는다.
  const { result } = useLoad(() => api.projects(), `projects:${projectId ?? ''}:${reloadKey}`);
  const projects = result.state === 'ready' ? result.data : [];
  // 내가 처리할 결정 요청, 리뷰와 수정 요청의 수. 화면을 옮길 때와 결정을 처리한 뒤에 다시 읽는다.
  const waiting = useDecisionCount(usePath());

  return (
    <AppFrame
      skip={t('shell.skip')}
      brand={<Brand compact href="/" onClick={onLinkClick} label={t('shell.home')} />}
      search={<FrameSearch href="/search" onClick={onLinkClick} current={top === 'search'} label={t('shell.search')} icon={<Search className="size-4 flex-none" aria-hidden="true" />} />}
      mineLabel={t('shell.mine')}
      mine={
        <>
          <FrameLink href="/decisions" onClick={onLinkClick} current={top === 'decisions'} label={t('nav.decisions')} count={waiting} countLabel={t('nav.decisions.count', { count: waiting })} icon={<Inbox className="size-4 flex-none" aria-hidden="true" />} />
          <Popover label={t('shell.alerts')} icon={<Bell className="size-4" aria-hidden="true" />}>
            <p className="px-4 py-5">{t('shell.alerts.empty')}</p>
          </Popover>
          <FrameLink href="/settings" onClick={onLinkClick} current={top === 'settings'} label={me.displayName} title={t('account.settings')} trailing={<Avatar name={me.displayName} kind={shapeOf(me.kind)} size="md" me />} />
        </>
      }
      navLabel={t('shell.projects')}
      nav={
        <NavTree
          title={t('projects.title')}
          all={{ href: '/', label: t('shell.allProjects'), icon: <List className="size-4" aria-hidden="true" /> }}
          onNavigate={onLinkClick}
          projects={projects.map((project) => ({
            id: project.id,
            name: project.name,
            // 지금 보는 프로젝트는 펼쳐 두고, 다른 프로젝트는 눌러서 펼친다.
            open: project.id === projectId,
            items: ITEMS.map((item) => ({
              key: item.id,
              href: `/projects/${project.id}${item.path}`,
              label: t(item.label),
              icon: <item.icon className="size-4 flex-none" aria-hidden="true" />,
              current: project.id === projectId && item.id === active,
            })),
          }))}
        />
      }
    >
      {children}
    </AppFrame>
  );
}
