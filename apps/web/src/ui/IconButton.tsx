import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';

/** 그림만 있는 단추. 글자가 없으므로 label을 반드시 준다. badge는 새 소식이 있다는 점이다. small은 카드나 표의 줄 안에 두는 작은 단추이며, 손가락 기기에서는 보이는 크기를 두고 누르는 영역만 넓힌다. */
export function IconButton({ label, badge = false, small = false, children, ...rest }: { label: string; badge?: boolean; small?: boolean; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'aria-label'>) {
  return (
    <button
      className={cx('relative grid flex-none cursor-pointer place-items-center rounded-md text-text-2 transition-colors duration-150 ease-out hover:bg-sunken hover:text-text aria-expanded:bg-sunken aria-expanded:text-text disabled:cursor-default disabled:opacity-50', small ? 'size-ctl-sm pointer-coarse:after:absolute pointer-coarse:after:-inset-2' : 'size-ctl-md pointer-coarse:size-touch', focusClass)}
      type="button"
      aria-label={label}
      {...rest}
    >
      {children}
      {badge ? <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-turn" /> : null}
    </button>
  );
}
