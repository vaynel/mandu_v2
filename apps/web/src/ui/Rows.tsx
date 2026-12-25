import type { MouseEventHandler, ReactNode } from 'react';
import { initial } from './Avatar.js';
import { cx, focusClass } from './cx.js';

/** 이름의 첫 글자를 담은 네모. 프로젝트를 나타낸다. ghost는 아직 들어가지 않은 프로젝트다. */
export function Glyph({ name, ghost = false }: { name: string; ghost?: boolean }) {
  return (
    <span className={cx('grid size-8 flex-none place-items-center rounded-lg text-base leading-tight font-semibold', ghost ? 'bg-surface text-text-2 shadow-line-strong' : 'bg-inverse text-on-inverse')} aria-hidden="true">
      {initial(name)}
    </span>
  );
}

/** 줄 목록. 패널 안에 여백 없이(flush) 둔다. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col divide-y divide-line">{children}</ul>;
}

/**
 * 목록의 한 줄: 앞의 표시(lead), 제목과 그 아래 설명, 오른쪽 끝의 표시나 단추(children).
 * href를 주면 줄 전체가 링크다. 링크인 줄에는 단추를 넣지 않는다. dense는 제목만 있는 낮은 줄이다.
 * wrap은 제목이 문장인 줄(결정 요청의 질문)이다. 제목을 자르지 않고 줄을 바꿔 모두 보인다.
 */
export function Row({ lead, title, sub, href, dense = false, wrap = false, onNavigate, children }: { lead?: ReactNode; title: ReactNode; sub?: ReactNode; href?: string; dense?: boolean; wrap?: boolean; onNavigate?: MouseEventHandler<HTMLAnchorElement>; children?: ReactNode }) {
  const inner = (
    <>
      {lead === undefined ? null : <span className="flex flex-none text-text-3">{lead}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <strong className={cx('font-medium text-text', dense ? 'text-sm' : wrap ? 'text-base leading-snug wrap-anywhere' : 'truncate text-base')}>{title}</strong>
        {sub === undefined ? null : <small className={cx('text-xs text-text-3', wrap && 'mt-1 wrap-anywhere')}>{sub}</small>}
      </span>
      {children}
    </>
  );
  const rowClass = cx('flex flex-wrap items-center gap-x-3 gap-y-2 px-4', dense ? 'min-h-ctl-lg py-2 pointer-coarse:min-h-touch' : 'min-h-16 py-3');
  return (
    <li>
      {href === undefined ? (
        <div className={rowClass}>{inner}</div>
      ) : (
        <a className={cx(rowClass, 'hover:bg-sunken', focusClass)} href={href} onClick={onNavigate}>
          {inner}
        </a>
      )}
    </li>
  );
}
