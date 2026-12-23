import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, focusClass } from './cx.js';

/** 단추 아래에 뜨는 메뉴. 여는 단추와 함께 relative인 요소 안에 둔다. align은 어느 쪽 끝을 맞출지다. */
export function Menu({ id, label, align = 'start', children }: { id: string; label: string; align?: 'start' | 'end'; children: ReactNode }) {
  return (
    <div id={id} className={cx('absolute top-full z-30 mt-1.5 flex min-w-touch flex-col rounded-xl bg-surface p-1 shadow-float', align === 'end' ? 'right-0' : 'left-0')} role="menu" aria-label={label}>
      {children}
    </div>
  );
}

/** 메뉴의 한 줄. checked를 주면 여럿 가운데 고른 것을 표시한다. 메뉴가 열릴 때 포커스를 받을 첫 줄에는 autoFocus를 준다. */
export function MenuItem({ checked, danger = false, autoFocus = false, onSelect, children }: { checked?: boolean; danger?: boolean; autoFocus?: boolean; onSelect(): void; children: ReactNode }) {
  return (
    <button
      className={cx('flex h-ctl-lg w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm whitespace-nowrap hover:bg-sunken pointer-coarse:h-touch', danger ? 'text-stop' : 'text-text', focusClass)}
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      autoFocus={autoFocus}
      onClick={onSelect}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {checked === true ? <Check className="size-4 flex-none" aria-hidden="true" /> : null}
    </button>
  );
}
