import { Bell, BookOpen, ChevronRight, Inbox, LayoutDashboard, List, LogOut, Search, Settings as SettingsIcon, SquareKanban, UsersRound } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { BrandMark, initial, useLoad, useToast } from './components.js';
import { api, type Me } from './lib/api.js';
import { useI18n } from './lib/i18n.js';
import type { MessageKey } from './lib/messages.js';
import { type NavItem, onLinkClick } from './lib/router.js';

const ITEMS: Array<{ id: NavItem; label: MessageKey; icon: typeof List; path: string }> = [
  { id: 'dashboard', label: 'nav.dashboard', icon: LayoutDashboard, path: '/dashboard' },
  { id: 'tasks', label: 'nav.tasks', icon: SquareKanban, path: '' },
  { id: 'team', label: 'nav.team', icon: UsersRound, path: '/team' },
  { id: 'wiki', label: 'nav.wiki', icon: BookOpen, path: '/wiki' },
  { id: 'settings', label: 'nav.settings', icon: SettingsIcon, path: '/settings' },
];

/**
 * 프로젝트 안에서 쓰는 틀. 위에는 검색, 내 결정함, 알림과 내 계정이 있고
 * 왼쪽에는 참여 중인 프로젝트가 모두 나오며 프로젝트마다 같은 메뉴를 펼친다.
 */
export function AppShell({
  me,
  projectId,
  active,
  top,
  children,
}: {
  me: Me;
  /** 지금 보고 있는 프로젝트. 프로젝트 밖의 화면(내 결정함, 검색)이면 null. */
  projectId: string | null;
  active: NavItem | null;
  top: 'decisions' | 'search' | null;
  children: ReactNode;
}) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  // 새로 만들거나 초대받은 프로젝트로 들어오면 목록을 다시 읽는다.
  const { result } = useLoad(() => api.projects(), `projects:${projectId ?? ''}`);
  const projects = result.state === 'ready' ? result.data : [];

  // 시안의 화면 틀은 body에 bare가 없을 때의 배치를 쓴다.
  useEffect(() => {
    document.body.classList.remove('bare');
    return () => document.body.classList.add('bare');
  }, []);

  async function logout() {
    try {
      window.location.assign(await api.logout());
    } catch (error) {
      toast(errorText(error));
    }
  }

  return (
    <>
      <a className="skip" href="#main">
        {t('shell.skip')}
      </a>
      <div className="app">
        <header className="topbar">
          <a className="brand" href="/" onClick={onLinkClick} aria-label={t('shell.home')}>
            <BrandMark />
            <span translate="no">Mandu</span>
          </a>
          <a className="search" href="/search" onClick={onLinkClick} aria-current={top === 'search' ? 'page' : undefined}>
            <Search className="ic" aria-hidden="true" />
            <span>{t('shell.search')}</span>
          </a>
          <nav className="topbar__right" aria-label={t('shell.mine')}>
            <a className="toplink" href="/decisions" onClick={onLinkClick} aria-current={top === 'decisions' ? 'page' : undefined}>
              <Inbox className="ic" aria-hidden="true" />
              <span>{t('nav.decisions')}</span>
            </a>
            <Alerts />
            <span className="topbar__name">{me.displayName}</span>
            <span className="av av--me" aria-hidden="true">
              {initial(me.displayName)}
            </span>
            <a className="iconbtn" href="/settings" onClick={onLinkClick} aria-label={t('account.settings')} title={t('account.settings')}>
              <SettingsIcon className="ic" aria-hidden="true" />
            </a>
            <button className="iconbtn" type="button" onClick={() => void logout()} aria-label={t('account.logout')} title={t('account.logout')}>
              <LogOut className="ic" aria-hidden="true" />
            </button>
          </nav>
        </header>

        <nav className="side" aria-label={t('shell.projects')}>
          <ul className="nav">
            <li className="nav__label">
              <span>{t('projects.title')}</span>
              <a href="/" onClick={onLinkClick} title={t('shell.allProjects')} aria-label={t('shell.allProjects')}>
                <List className="ic" aria-hidden="true" />
              </a>
            </li>
            {projects.map((project) => (
              <li key={project.id}>
                {/* 지금 보는 프로젝트는 펼쳐 두고, 다른 프로젝트는 눌러서 펼친다. */}
                <details open={project.id === projectId}>
                  <summary title={project.name}>
                    <ChevronRight className="ic tree__caret" aria-hidden="true" />
                    <span className="switcher__glyph" aria-hidden="true">
                      {initial(project.name)}
                    </span>
                    <span className="nav__name">{project.name}</span>
                  </summary>
                  <ul>
                    {ITEMS.map((item) => (
                      <li key={item.id}>
                        <a
                          href={`/projects/${project.id}${item.path}`}
                          onClick={onLinkClick}
                          title={t(item.label)}
                          aria-current={project.id === projectId && item.id === active ? 'page' : undefined}
                        >
                          <item.icon className="ic" aria-hidden="true" />
                          <span>{t(item.label)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </nav>

        <main className="main" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </>
  );
}

/** 알림. 아직 알림을 만드는 기능이 없어 빈 상태만 보여 준다. */
function Alerts() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const popId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div className="pop-anchor" ref={root}>
      <button className="iconbtn" type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? popId : undefined} aria-label={t('shell.alerts')} onClick={() => setOpen((value) => !value)}>
        <Bell className="ic" aria-hidden="true" />
      </button>
      {open ? (
        <div className="pop pop--alerts" id={popId} role="dialog" aria-label={t('shell.alerts')}>
          <p className="pop__empty">{t('shell.alerts.empty')}</p>
        </div>
      ) : null}
    </div>
  );
}
