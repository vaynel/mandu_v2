import type { ReactNode } from 'react';
import { cx } from './cx.js';

/**
 * 화면 아래에 붙는 동작 줄. 좁은 화면에서 지금 할 일(다음 단계, 통과, 되돌리기)을 글을 어디까지 읽었든 엄지로 누르게 한다.
 * children의 단추는 폭을 똑같이 나눠 갖고, 처음 것(주 동작)이 오른쪽 끝에 온다. lead는 왼쪽 끝의 아이콘 단추(더 보기)다.
 * 화면 틀(Page)의 마지막에 두면 틀의 여백을 넘어 화면 폭을 다 쓰고, 내용이 짧아도 화면 아래에 붙는다. 흐름 안에 있어 내용의 끝을 가리지 않는다.
 * 기기의 아래쪽 안전 영역만큼 아래를 띄운다. embedded는 견본처럼 다른 상자 안에 그릴 때다.
 */
export function ActionBar({ label, lead, embedded = false, children }: { label: string; lead?: ReactNode; embedded?: boolean; children: ReactNode }) {
  return (
    <div className={cx('border-t border-line bg-surface pb-safe', !embedded && 'sticky bottom-0 z-20 -mx-4 mt-auto -mb-10 sm:-mx-6 sm:-mb-12 lg:-mx-8')} role="group" aria-label={label}>
      <div className="flex items-center gap-2 px-4 py-2">
        {lead}
        <div className="flex min-w-0 flex-1 flex-row-reverse gap-2 *:min-w-0 *:flex-1 *:overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
