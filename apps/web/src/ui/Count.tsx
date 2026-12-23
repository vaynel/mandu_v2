import { cx } from './cx.js';

/** 개수. turn은 사람이 확인할 것의 개수다. */
export function Count({ value, turn = false }: { value: number; turn?: boolean }) {
  return <span className={cx('text-xs tabular-nums', turn ? 'font-semibold text-turn' : 'font-medium text-text-3')}>{value}</span>;
}
