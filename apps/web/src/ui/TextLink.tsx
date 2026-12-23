import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';

/** 글 안의 링크. quiet는 본문 색으로 두고 올렸을 때만 밑줄을 긋는다(목록의 제목처럼 줄 전체가 링크일 때). area는 표의 줄처럼 글 밖에 혼자 놓인 링크에 주며, 손가락 기기에서 누르는 영역을 위아래로 넓힌다. */
export function TextLink({ quiet = false, area = false, children, ...rest }: { quiet?: boolean; area?: boolean; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'style'>) {
  return (
    <a className={cx('rounded-sm underline-offset-2', quiet ? 'text-text hover:underline' : 'text-accent underline', area && 'relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3', focusClass)} {...rest}>
      {children}
    </a>
  );
}
