import type { DragEventHandler, MouseEventHandler, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';
import { type Status, StatusDot } from './StatusDot.js';

/** 달력 위의 줄: 보고 있는 달의 이름과 달을 옮기는 단추(children). 달 이름이 바뀌면 화면 읽기 프로그램에 알린다. */
export function MonthNav({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <h2 className="order-last ml-2 text-md leading-tight font-semibold text-text" aria-live="polite">
        {title}
      </h2>
      {children}
    </div>
  );
}

/** 한 달의 달력. weekdays는 첫 줄의 요일 이름 일곱 개, children은 날짜 칸(MonthDay)이다. */
export function MonthGrid({ label, weekdays, children }: { label: string; weekdays: string[]; children: ReactNode }) {
  return (
    <div className="grid min-w-0 flex-1 grid-cols-7 gap-px overflow-hidden rounded-xl bg-line shadow-card" role="grid" aria-label={label}>
      {weekdays.map((name) => (
        <div key={name} className="flex h-ctl-md items-center justify-center bg-surface text-xs text-text-3 sm:justify-start sm:px-2" role="columnheader">
          {name}
        </div>
      ))}
      {children}
    </div>
  );
}

/**
 * 달력의 날짜 칸. label은 화면 읽기 프로그램이 읽는 날짜, day는 칸에 적는 숫자다.
 * out은 앞뒤 달의 날, today는 오늘, over는 끌어 온 업무가 위에 있을 때다.
 */
export function MonthDay({
  label,
  day,
  out = false,
  today = false,
  over = false,
  children,
  ...drag
}: {
  label: string;
  day: number;
  out?: boolean;
  today?: boolean;
  over?: boolean;
  children?: ReactNode;
  onDragOver?: DragEventHandler<HTMLElement>;
  onDragLeave?: DragEventHandler<HTMLElement>;
  onDrop?: DragEventHandler<HTMLElement>;
}) {
  return (
    <div className={cx('flex min-h-16 min-w-0 flex-col gap-1 p-0.5 sm:min-h-day sm:p-1.5', out ? 'bg-bg' : 'bg-surface', over && 'outline-2 -outline-offset-2 outline-text')} role="gridcell" aria-label={label} data-out={out ? '' : undefined} {...drag}>
      <span className={cx('inline-grid h-ctl-xs min-w-6 place-items-center self-center rounded-full px-1 text-xs tabular-nums sm:self-start', today ? 'bg-inverse font-semibold text-on-inverse' : out ? 'text-text-3' : 'text-text-2')} data-testid="month-date">
        {day}
      </span>
      {children}
    </div>
  );
}

/** 날짜 칸 안의 업무 하나. 상태는 점으로(좁은 화면에서는 감춘다), 마감이 지난 것(late)은 멈춤의 색으로, 끝난 것은 흐리게 줄을 그어 보인다. 제목은 두 줄까지 보인다. */
export function MonthItem({
  status,
  late = false,
  href,
  onNavigate,
  draggable = false,
  onDragStart,
  children,
}: {
  status: Status;
  late?: boolean;
  href: string;
  onNavigate?: MouseEventHandler<HTMLAnchorElement>;
  draggable?: boolean;
  onDragStart?: DragEventHandler<HTMLAnchorElement>;
  children: ReactNode;
}) {
  const toneClass = status === 'done' ? 'text-text-3 line-through hover:bg-sunken' : late ? 'bg-stop-bg text-stop' : 'bg-sunken text-text';
  return (
    <a className={cx('flex items-start gap-1.5 rounded-sm px-1 py-0.5 text-2xs leading-snug sm:px-1.5 sm:text-xs pointer-coarse:min-h-touch', toneClass, draggable && 'cursor-grab', focusClass)} href={href} onClick={onNavigate} draggable={draggable} onDragStart={onDragStart}>
      <span className="mt-1 hidden flex-none sm:flex">
        <StatusDot status={status} />
      </span>
      <span className="line-clamp-2 min-w-0 wrap-anywhere">{children}</span>
    </a>
  );
}
