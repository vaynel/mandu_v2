import type { DragEventHandler, ReactNode } from 'react';
import { Count } from './Count.js';
import { cx } from './cx.js';
import { type Status, StatusDot } from './StatusDot.js';

/** 칸반. 열을 옆으로 늘어놓는다. 좁은 화면에서는 화면 끝까지 넓혀 한 열씩 옆으로 민다. */
export function Board({ children }: { children: ReactNode }) {
  return <div className="-mx-4 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:snap-none sm:px-0 sm:pb-0">{children}</div>;
}

/**
 * 칸반의 열 하나: 상태 점, 이름, 개수와 그 아래의 카드들. 넓은 화면에서는 화면 높이를 넘지 않고 카드가 많으면 열 안에서 민다.
 * over는 끌어 온 카드가 위에 있을 때다. 카드가 없으면(count가 0) empty의 글을 보인다. footer는 카드 아래의 단추다.
 */
export function BoardColumn({
  id,
  status,
  title,
  count,
  over = false,
  empty,
  footer,
  children,
  ...drag
}: {
  id: string;
  status: Status;
  title: string;
  count: number;
  over?: boolean;
  empty: string;
  footer?: ReactNode;
  children: ReactNode;
  onDragOver?: DragEventHandler<HTMLElement>;
  onDragLeave?: DragEventHandler<HTMLElement>;
  onDrop?: DragEventHandler<HTMLElement>;
}) {
  return (
    <section className={cx('flex w-4/5 flex-none snap-center flex-col gap-1 rounded-xl bg-sunken p-2 sm:max-h-board sm:w-auto sm:max-w-1/4 sm:min-w-col sm:flex-1 sm:basis-0', over && 'outline-2 -outline-offset-2 outline-text')} aria-labelledby={id} {...drag}>
      <header className="flex h-ctl-sm flex-none items-center gap-2 px-1.5">
        <StatusDot status={status} />
        <h2 id={id} className="text-sm font-semibold text-text">
          {title}
        </h2>
        <span className="flex" data-testid="column-count">
          <Count value={count} />
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 sm:-m-0.5 sm:overflow-y-auto sm:overscroll-contain sm:p-0.5" data-testid="column-cards">
        {count === 0 ? <p className="px-1.5 py-3 text-sm text-text-3">{empty}</p> : children}
        {footer === undefined || footer === null ? null : <div className="flex">{footer}</div>}
      </div>
    </section>
  );
}

/** 칸반 위의 범례. 카드의 표식이 무엇을 뜻하는지 한 줄로 알린다. */
export function BoardLegend({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-2">
      <span className="text-text-3">{label}</span>
      {children}
    </p>
  );
}
