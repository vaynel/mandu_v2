import { cx } from './cx.js';

/**
 * 개수. turn은 사람이 확인할 것의 개수다.
 * pill은 위쪽 줄처럼 가라앉은 바탕 위에 둘 때 쓴다. 사람 차례의 옅은 바탕을 깔아 글자의 대비를 지킨다.
 * on은 켜진 것의 수다(켜진 필터). 켜진 필터와 같이 색을 뒤집은 원에 적는다.
 */
export function Count({ value, turn = false, pill = false, on = false }: { value: number; turn?: boolean; pill?: boolean; on?: boolean }) {
  return (
    <span className={cx('text-xs tabular-nums', on ? 'bg-inverse font-semibold text-on-inverse' : turn || pill ? 'font-semibold text-turn' : 'font-medium text-text-3', (pill || on) && 'inline-flex h-5 min-w-5 flex-none items-center justify-center rounded-full px-1.5', pill && !on && 'bg-turn-bg')}>
      {value}
    </span>
  );
}
