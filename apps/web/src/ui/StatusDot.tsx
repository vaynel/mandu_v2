import { cx } from './cx.js';

export type Status = 'todo' | 'active' | 'review' | 'done' | 'canceled';

const STATUS_CLASS: Record<Status, string> = {
  todo: 'border border-mark',
  active: 'bg-accent',
  review: 'bg-turn',
  done: 'bg-ok',
  canceled: 'bg-mark',
};

/** 업무 상태의 점. 색만으로 알리지 않도록 옆에 상태 이름을 함께 적거나 label을 준다. */
export function StatusDot({ status, label }: { status: Status; label?: string }) {
  return <span className={cx('inline-block size-2 flex-none rounded-full', STATUS_CLASS[status])} role={label === undefined ? undefined : 'img'} aria-label={label} />;
}
