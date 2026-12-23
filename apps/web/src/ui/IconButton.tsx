import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';

/** 그림만 있는 단추. 글자가 없으므로 label을 반드시 준다. badge는 새 소식이 있다는 점이다. */
export function IconButton({ label, badge = false, children, ...rest }: { label: string; badge?: boolean; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'aria-label'>) {
  return (
    <button
      className={cx('relative grid size-ctl-md flex-none cursor-pointer place-items-center rounded-md text-text-2 transition-colors duration-150 ease-out hover:bg-sunken hover:text-text aria-expanded:bg-sunken aria-expanded:text-text disabled:cursor-default disabled:opacity-50 pointer-coarse:size-touch', focusClass)}
      type="button"
      aria-label={label}
      {...rest}
    >
      {children}
      {badge ? <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-turn" /> : null}
    </button>
  );
}
