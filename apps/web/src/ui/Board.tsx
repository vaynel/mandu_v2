import type { DragEventHandler, ReactNode } from 'react';
import { Count } from './Count.js';
import { cx, focusClass } from './cx.js';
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

export interface BoardSwitchItem<S extends Status> {
  status: S;
  title: string;
  count: number;
  /** 화면 읽기 프로그램이 읽는 이름. 개수를 함께 적는다("진행 중, 3건"). */
  name: string;
}

/**
 * 상태를 고르는 줄. 좁은 화면의 칸반에서 열을 옆으로 미는 대신 상태 하나를 골라 그 카드만 세로로 본다(BoardStack).
 * 보기 전환과 같은 바탕과 고른 모양을 쓰고, 상태들이 폭을 똑같이 나눠 갖는다. 탭이므로 좌우 화살표와 Home, End로 옮긴다.
 * 고른 상태의 카드는 id가 `${id}-panel`인 곳에 둔다. pinned는 화면 틀 안에서 카드를 내려 읽는 동안에도 위에 붙여 둘 때다.
 */
export function BoardSwitch<S extends Status>({ id, label, items, active, pinned = false, onChange }: { id: string; label: string; items: Array<BoardSwitchItem<S>>; active: S; pinned?: boolean; onChange(status: S): void }) {
  return (
    <div className={cx(pinned && 'sticky top-0 z-20 -mx-4 -my-2 bg-bg px-4 py-2')}>
      <div className="flex gap-0.5 rounded-lg bg-sunken p-0.5" role="tablist" aria-label={label}>
        {items.map((item) => {
          const selected = item.status === active;
          return (
            <button
              key={item.status}
              id={`${id}-${item.status}`}
              type="button"
              role="tab"
              aria-label={item.name}
              aria-selected={selected}
              aria-controls={`${id}-panel`}
              tabIndex={selected ? 0 : -1}
              className={cx('flex h-touch min-w-0 flex-1 basis-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md px-1 text-sm whitespace-nowrap transition-colors duration-150 ease-out', selected ? 'bg-surface font-semibold text-text shadow-card' : 'text-text-2 hover:text-text', focusClass)}
              onClick={() => onChange(item.status)}
              onKeyDown={(event) => {
                const at = items.findIndex((other) => other.status === active);
                const to = event.key === 'ArrowRight' ? (at + 1) % items.length : event.key === 'ArrowLeft' ? (at + items.length - 1) % items.length : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
                if (to === -1) return;
                event.preventDefault();
                onChange(items[to]!.status);
                document.getElementById(`${id}-${items[to]!.status}`)?.focus();
              }}
            >
              <StatusDot status={item.status} />
              <span className="truncate">{item.title}</span>
              <Count value={item.count} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 상태를 고르는 줄(BoardSwitch)에서 고른 상태의 카드를 세로로 쌓는 자리. id는 그 줄에 준 것과 같고 status는 고른 상태다.
 * 카드가 없으면(count가 0) empty의 글을 보인다. footer는 카드 아래의 단추다. over는 끌어 온 카드가 위에 있을 때다.
 */
export function BoardStack({
  id,
  status,
  count,
  over = false,
  empty,
  footer,
  children,
  ...drag
}: {
  id: string;
  status: Status;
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
    <div id={`${id}-panel`} className={cx('flex flex-col gap-2 rounded-xl', over && 'outline-2 outline-offset-2 outline-text')} role="tabpanel" aria-labelledby={`${id}-${status}`} data-testid="column-cards" {...drag}>
      {count === 0 ? <p className="px-1.5 py-6 text-center text-sm text-text-3">{empty}</p> : children}
      {footer === undefined || footer === null ? null : <div className="flex">{footer}</div>}
    </div>
  );
}
