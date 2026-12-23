import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';

/** 글 안의 링크. quiet는 본문 색으로 두고 올렸을 때만 밑줄을 긋는다(목록의 제목처럼 줄 전체가 링크일 때). */
export function TextLink({ quiet = false, children, ...rest }: { quiet?: boolean; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'style'>) {
  return (
    <a className={cx('rounded-sm underline-offset-2', quiet ? 'text-text hover:underline' : 'text-accent underline', focusClass)} {...rest}>
      {children}
    </a>
  );
}
