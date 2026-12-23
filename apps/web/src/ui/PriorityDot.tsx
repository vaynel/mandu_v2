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
