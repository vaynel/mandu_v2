import { CalendarDays } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from './cx.js';

const TONE_CLASS = { plain: '', strong: 'font-medium text-text', late: 'font-medium text-stop' } as const;

/**
 * 마감이나 기간을 적는 글. late는 마감이 지났을 때, strong은 눈에 띄어야 하는 날짜(오늘 마감, 카드의 기간)다.
 * icon을 주면 앞에 달력 그림을 둔다. title은 올렸을 때 보이는 원래 날짜다.
 */
export function DueDate({ tone = 'plain', icon = false, title, children }: { tone?: keyof typeof TONE_CLASS; icon?: boolean; title?: string; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1 whitespace-nowrap', TONE_CLASS[tone])} title={title}>
      {icon ? <CalendarDays className={cx('size-3 flex-none', tone !== 'late' && 'text-text-3')} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
