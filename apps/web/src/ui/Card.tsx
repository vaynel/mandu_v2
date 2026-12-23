import type { ReactNode } from 'react';
import { cx } from './cx.js';

/** 목록 안의 한 건(칸반의 업무, 프로젝트). lift는 누를 수 있는 카드에 주며 올렸을 때 떠오른다. */
export function Card({ lift = false, children }: { lift?: boolean; children: ReactNode }) {
  return <div className={cx('relative min-w-0 rounded-lg bg-surface p-3 shadow-card', lift && 'transition-shadow duration-150 ease-out hover:shadow-up focus-within:shadow-up')}>{children}</div>;
}
