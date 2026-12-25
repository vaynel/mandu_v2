import type { DragEventHandler, MouseEventHandler, ReactNode } from 'react';
import { Avatar } from './Avatar.js';
import { Card } from './Card.js';
import { cx, focusClass } from './cx.js';

/**
 * 칸반의 업무 카드. 제목(두 줄까지)이 카드 전체를 덮는 링크이고, mark는 제목 앞의 우선순위 점, menu는 오른쪽 위의 동작 단추다.
 * 그 아래에 단계 줄과 정보 줄(TaskCardInfo), 하위 업무(TaskCardSubs)를 children으로 둔다. draggable이면 끌어 옮길 수 있다.
 */
export function TaskCard({
  taskId,
  title,
  href,
  onNavigate,
  mark,
  menu,
  draggable = false,
  onDragStart,
  children,
}: {
  taskId: string;
  title: string;
  href: string;
  onNavigate?: MouseEventHandler<HTMLAnchorElement>;
  mark?: ReactNode;
  menu?: ReactNode;
  draggable?: boolean;
  onDragStart?: DragEventHandler<HTMLElement>;
  children?: ReactNode;
}) {
  return (
    <article className={cx('min-w-0', draggable && 'cursor-grab')} data-task={taskId} draggable={draggable} onDragStart={onDragStart}>
      <Card lift>
        <div className="flex items-start gap-1">
          {/* 점은 제목 글 밖에 둔다. 글 안에 두면 띄어쓰기 없는 긴 제목이 통째로 다음 줄로 밀려 점만 첫 줄에 남는다. */}
          {mark === undefined || mark === null ? null : <span className="mt-1.5 mr-0.5 flex flex-none empty:hidden">{mark}</span>}
          <h3 className="line-clamp-2 min-w-0 flex-1 text-base leading-snug font-semibold wrap-anywhere text-text" data-testid="card-title">
            <a className="outline-none after:absolute after:inset-0 after:rounded-lg after:outline-accent focus-visible:after:outline-2" href={href} onClick={onNavigate}>
              {title}
            </a>
          </h3>
          {menu === undefined || menu === null ? null : <div className="z-10 -my-1 -mr-1 flex-none focus-within:z-30">{menu}</div>}
        </div>
        {children}
      </Card>
    </article>
  );
}

/** 카드의 정보 한 줄. 순서는 늘 같다: 기간(period), 표식(children), 오른쪽 끝의 담당자. 담당자는 이름의 첫 글자만 보이고 이름은 화면 읽기 프로그램과 올렸을 때 알린다. */
export function TaskCardInfo({ period, owner, ownerKind = 'person', ownerLabel, children }: { period: ReactNode; /** 담당자의 이름. 정해지지 않았으면 null */ owner: string | null; /** 담당자가 AI 팀원이면 ai. 둥근 사각형으로 보인다 */ ownerKind?: 'person' | 'ai'; /** 담당자의 이름, 없으면 없다는 말. AI 팀원이면 그 말도 함께 적는다 */ ownerLabel: string; children?: ReactNode }) {
  return (
    <div className="mt-3 flex min-h-ctl-sm flex-wrap items-center gap-x-2 gap-y-1 text-xs whitespace-nowrap text-text-2" data-testid="card-info">
      <span className="inline-flex" data-testid="card-period">
        {period}
      </span>
      {children}
      <span className="z-10 ml-auto inline-flex flex-none" title={ownerLabel} data-testid="card-owner">
        <Avatar name={owner} kind={ownerKind} />
        <span className="sr-only">{ownerLabel}</span>
      </span>
    </div>
  );
}

const CHIP_TONE_CLASS = { plain: 'text-text-3', turn: 'font-medium text-turn', stop: 'text-stop' } as const;

/**
 * 정보 줄의 표식: 그림과 짧은 숫자. label은 화면 읽기 프로그램이 읽고 올렸을 때 보이는 말이다.
 * onToggle을 주면 아래를 펴고 접는 단추가 된다(하위 업무).
 */
export function TaskCardChip({ icon, label, tone = 'plain', expanded, onToggle, children }: { icon: ReactNode; label: string; tone?: keyof typeof CHIP_TONE_CLASS; expanded?: boolean; onToggle?: () => void; children?: ReactNode }) {
  if (onToggle !== undefined) {
    return (
      <button
        className={cx('relative z-10 -mx-1 inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-sm px-1 text-text-2 hover:bg-sunken hover:text-text aria-expanded:bg-sunken aria-expanded:text-text pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2', focusClass)}
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {icon}
        <span className="sr-only">{label} </span>
        {children}
      </button>
    );
  }
  return (
    <span className={cx('inline-flex items-center gap-0.5', CHIP_TONE_CLASS[tone])} title={label}>
      {icon}
      <span className="sr-only">{label}</span>
      {children === undefined ? null : <span aria-hidden="true">{children}</span>}
    </span>
  );
}

/** 카드 아래로 펼치는 하위 업무의 목록. */
export function TaskCardSubs({ children }: { children: ReactNode }) {
  return <ul className="relative z-10 mt-2 flex flex-col border-t border-line pt-1">{children}</ul>;
}

/** 하위 업무 한 줄: 상태 점(lead), 제목 링크, 오른쪽의 짧은 설명. 줄 전체를 눌러도 열린다. */
export function TaskCardSub({ lead, title, href, onNavigate, note }: { lead: ReactNode; title: string; href: string; onNavigate?: MouseEventHandler<HTMLAnchorElement>; note: ReactNode }) {
  return (
    <li className="relative flex min-h-ctl-lg items-center gap-2 py-1 pointer-coarse:min-h-touch">
      {lead}
      <a className={cx('min-w-0 flex-1 rounded-sm text-sm leading-snug font-medium wrap-anywhere text-text after:absolute after:inset-0 hover:underline', focusClass)} href={href} onClick={onNavigate}>
        {title}
      </a>
      <small className="max-w-1/2 flex-none truncate text-xs text-text-3">{note}</small>
    </li>
  );
}
