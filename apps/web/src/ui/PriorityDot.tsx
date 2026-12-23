import type { ReactNode } from 'react';
import { cx } from './cx.js';

export type Priority = 'urgent' | 'high' | 'normal' | 'low';

const PRIORITY_CLASS: Record<Exclude<Priority, 'normal'>, string> = {
  urgent: 'bg-stop',
  high: 'bg-text',
  low: 'bg-mark',
};

/** 우선순위의 점. 보통은 점이 없다. label은 화면 읽기 프로그램이 읽는 이름이다. */
export function PriorityDot({ priority, label }: { priority: Priority; label: string }) {
  if (priority === 'normal') return null;
  return <span className={cx('inline-block size-2 flex-none rounded-full', PRIORITY_CLASS[priority])} role="img" aria-label={label} />;
}

/** 점과 이름을 함께 적는다(목록의 칸, 범례). 보통은 점을 그리지 않고 자리만 비워 이름의 시작을 맞춘다. */
export function PriorityLabel({ priority, children }: { priority: Priority; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={cx('size-2 flex-none rounded-full', priority !== 'normal' && PRIORITY_CLASS[priority])} aria-hidden="true" />
      {children}
    </span>
  );
}
