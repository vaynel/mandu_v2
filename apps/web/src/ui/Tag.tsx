import type { ReactNode } from 'react';
import { cx } from './cx.js';

export type TagTone = 'neutral' | 'turn' | 'ok' | 'stop' | 'line';

const TONE_CLASS: Record<TagTone, string> = {
  neutral: 'bg-sunken text-text-2',
  turn: 'bg-turn-bg text-turn',
  ok: 'bg-ok-bg text-ok',
  stop: 'bg-stop-bg text-stop',
  line: 'text-text-2 shadow-line-strong',
};

/** 짧은 표시. 누를 수 없다. 색은 뜻이 있을 때만 쓴다: turn은 사람 차례, ok는 통과, stop은 멈춤. */
export function Tag({ tone = 'neutral', children }: { tone?: TagTone; children: ReactNode }) {
  return <span className={cx('inline-flex h-5 flex-none items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap', TONE_CLASS[tone])}>{children}</span>;
}
