import type { ReactNode } from 'react';
import { Count } from './Count.js';
import { cx, focusClass } from './cx.js';

/**
 * 로그인한 뒤 모든 화면이 쓰는 틀. 위쪽 줄에 로고, 검색, 내 것(결정함, 알림, 계정)이 있고
 * 왼쪽에 메뉴, 오른쪽에 화면의 내용이 온다. 좁은 화면에서는 메뉴가 위쪽 줄 아래로 올라간다.
 */
export function AppFrame({ embedded = false, skip, brand, search, mine, mineLabel, nav, navLabel, children }: { /** 견본처럼 다른 상자 안에 그릴 때. 화면 높이 대신 상자의 높이를 채운다. */ embedded?: boolean; skip: string; brand: ReactNode; search: ReactNode; mine: ReactNode; mineLabel: string; nav: ReactNode; navLabel: string; children: ReactNode }) {
  return (
    <div className={cx('relative flex flex-col bg-sunken font-sans text-base leading-normal text-text', embedded ? 'h-full' : 'h-dvh')}>
      <a className={cx('sr-only top-2 left-2 z-50 items-center rounded-md bg-inverse text-on-inverse focus:not-sr-only focus:absolute focus:flex focus:h-touch focus:px-3', focusClass)} href="#main">
        {skip}
      </a>
      <header className="flex h-topbar flex-none items-center gap-2 pr-2 md:pr-4">
        <div className="flex flex-none items-center pr-2 pl-4 md:w-rail lg:w-side">{brand}</div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1 md:justify-between md:gap-2">
          {search}
          <nav className="flex flex-none items-center gap-1" aria-label={mineLabel}>
            {mine}
          </nav>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav className="flex-none overflow-x-auto px-2 py-1 md:w-rail md:overflow-x-visible md:overflow-y-auto md:pb-3 lg:w-side" aria-label={navLabel}>
          {nav}
        </nav>
        <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-bg shadow-line outline-none md:rounded-tl-xl">
          {children}
        </main>
      </div>
    </div>
  );
}

/** 위쪽 줄의 검색. 좁은 화면에서는 그림만 남는다. */
export function FrameSearch({ icon, label, current, ...rest }: { icon: ReactNode; label: string; current: boolean; href: string; onClick?: React.MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <a
      className={cx('flex size-ctl-md flex-none items-center justify-center gap-2 rounded-md text-sm text-text-2 hover:text-text md:w-full md:max-w-search md:justify-start md:bg-surface md:px-2 md:text-text-3 md:shadow-line-strong pointer-coarse:size-touch md:pointer-coarse:h-ctl-lg md:pointer-coarse:w-full', focusClass)}
      aria-current={current ? 'page' : undefined}
      aria-label={label}
      {...rest}
    >
      {icon}
      <span className="hidden truncate md:inline">{label}</span>
    </a>
  );
}

/**
 * 위쪽 줄의 링크(내 결정함, 내 계정). 좁은 화면에서는 label을 감추고 그림만 남긴다.
 * count는 내가 처리할 것의 개수다. 0이면 보이지 않고, 좁은 화면에서도 그림 옆에 남는다.
 * 개수가 있으면 countLabel("내 결정함, 3건")을 이름으로 읽는다.
 */
export function FrameLink({ icon, label, title, current, trailing, count = 0, countLabel, ...rest }: { icon?: ReactNode; label: string; title?: string; current: boolean; trailing?: ReactNode; count?: number; countLabel?: string; href: string; onClick?: React.MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <a
      className={cx('flex h-ctl-md flex-none items-center gap-2 rounded-md px-2 text-sm font-medium text-text-2 hover:bg-surface hover:text-text current:bg-surface current:text-text current:shadow-card pointer-coarse:h-touch', focusClass)}
      aria-current={current ? 'page' : undefined}
      aria-label={count > 0 && countLabel !== undefined ? countLabel : (title ?? label)}
      title={title}
      {...rest}
    >
      {icon}
      <span className="hidden md:inline">{label}</span>
      {count > 0 ? <Count value={count} pill /> : null}
      {trailing}
    </a>
  );
}
