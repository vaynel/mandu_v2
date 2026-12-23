import type { ReactNode } from 'react';
import { cx } from './cx.js';

export type TextTone = 'text' | 'quiet' | 'faint' | 'stop';

const TONE_CLASS: Record<TextTone, string> = {
  text: 'text-text',
  quiet: 'text-text-2',
  faint: 'text-text-3',
  stop: 'text-stop',
};

const SIZE_CLASS = { xs: 'text-xs', sm: 'text-sm', base: 'text-base' } as const;

/**
 * 요소 밖에 놓이는 짧은 글: 제목 아래의 설명, 값 옆의 덧붙임, 입력란 아래의 안내.
 * faint는 덜 중요한 설명, stop은 늦음이나 멈춤이다. block을 주면 한 문단이 된다.
 */
export function Text({ tone = 'quiet', size = 'sm', strong = false, block = false, title, children }: { tone?: TextTone; size?: keyof typeof SIZE_CLASS; strong?: boolean; block?: boolean; title?: string; children: ReactNode }) {
  const className = cx('leading-snug wrap-anywhere', TONE_CLASS[tone], SIZE_CLASS[size], strong && 'font-medium');
  return block ? (
    <p className={className} title={title}>
      {children}
    </p>
  ) : (
    <span className={className} title={title}>
      {children}
    </span>
  );
}
