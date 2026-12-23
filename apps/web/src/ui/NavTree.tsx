import { ChevronRight } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';
import { initial } from './Avatar.js';
import { cx, focusClass } from './cx.js';

export interface NavProject {
  id: string;
  name: string;
  /** 지금 보고 있는 프로젝트. 펼쳐 두고, 좁은 화면에서는 이것만 보인다. */
  open: boolean;
  items: Array<{ key: string; href: string; label: string; icon: ReactNode; current: boolean }>;
}

const hoverClass = 'hover:bg-surface hover:text-text';

/**
 * 왼쪽 메뉴. 참여 중인 프로젝트가 모두 나오고 프로젝트마다 같은 메뉴를 펼친다.
 * 중간 폭에서는 그림만 보이고, 좁은 화면에서는 지금 프로젝트의 메뉴만 한 줄로 보인다.
 */
export function NavTree({ title, all, projects, onNavigate }: { title: string; all: { href: string; label: string; icon: ReactNode }; projects: NavProject[]; onNavigate?: MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <ul className="flex flex-col gap-0.5">
      <li className="hidden h-ctl-sm items-center pr-1 pl-2 text-xs text-text-3 lg:flex">
        <span>{title}</span>
        <a className={cx('ml-auto grid size-6 place-items-center rounded-sm', hoverClass, focusClass)} href={all.href} title={all.label} aria-label={all.label} onClick={onNavigate}>
          {all.icon}
        </a>
      </li>
      {projects.map((project) => (
        <li key={project.id} className={cx(!project.open && 'hidden md:block')}>
          <details className="group" open={project.open}>
            <summary className={cx('flex h-ctl-md cursor-pointer items-center gap-2 rounded-md pr-2 pl-1 font-medium text-text-2 no-marker group-open:text-text md:h-ctl-lg md:justify-center md:px-0 lg:justify-start lg:pr-2 lg:pl-1', hoverClass, focusClass)} title={project.name}>
              <ChevronRight className="hidden size-4 flex-none text-text-3 transition-transform duration-150 ease-out group-open:rotate-90 lg:block" aria-hidden="true" />
              <span className="grid size-5 flex-none place-items-center rounded-sm bg-surface text-2xs leading-tight font-semibold text-text-2 shadow-line-strong group-open:bg-inverse group-open:text-on-inverse group-open:shadow-none" aria-hidden="true">
                {initial(project.name)}
              </span>
              <span className="min-w-0 flex-1 truncate md:hidden lg:block">{project.name}</span>
            </summary>
            <ul className="flex gap-0.5 overflow-x-auto md:flex-col md:overflow-x-visible md:pb-2 lg:ml-3 lg:border-l lg:border-line lg:pl-2">
              {project.items.map((item) => (
                <li key={item.key} className="flex-none">
                  <a
                    className={cx('flex h-ctl-lg items-center gap-2 rounded-md px-2 whitespace-nowrap text-text-2 current:bg-surface current:font-medium current:text-text current:shadow-card md:justify-center md:px-0 lg:h-ctl-md lg:justify-start lg:px-2 pointer-coarse:h-touch', hoverClass, focusClass)}
                    href={item.href}
                    title={item.label}
                    aria-current={item.current ? 'page' : undefined}
                    onClick={onNavigate}
                  >
                    {item.icon}
                    <span className="md:sr-only lg:not-sr-only">{item.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}
