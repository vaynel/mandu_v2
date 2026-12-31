import { ChevronRight } from 'lucide-react';
import type { MouseEventHandler, ReactNode } from 'react';
import { cx } from './cx.js';

/* 색을 뒤집은 바탕에서는 강조색 테두리의 대비가 모자라 글자색으로 두른다. 줄이 상자에 꽉 차므로 안쪽에 그린다. */
const rowClass = 'group flex min-h-touch items-center gap-1 rounded-sm outline-on-inverse focus-visible:outline-2 focus-visible:-outline-offset-2';

/**
 * 색을 뒤집은 상자. 지금 사람이 처리할 것을 한 화면에서 가장 먼저 보이게 한다. 화면에 하나만 둔다.
 * 넓은 화면에서는 제목을 왼쪽에, 줄을 오른쪽에 두어 상자가 비어 보이지 않게 한다. 줄은 SpotlightRow, 나머지를 보러 가는 줄은 SpotlightMore다.
 */
export function Spotlight({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col rounded-xl bg-inverse px-4 pt-3 pb-1 text-on-inverse md:flex-row md:gap-6 md:px-5 md:py-2" aria-labelledby={id}>
      <h2 id={id} className="pb-2 text-lg leading-tight font-semibold md:w-side md:flex-none md:py-3">
        {title}
      </h2>
      <ul className="min-w-0 flex-1 divide-y divide-on-inverse/15 border-t border-on-inverse/15 md:border-t-0">{children}</ul>
    </section>
  );
}

/** 상자 안의 한 줄: 종류와 제목. 제목은 한 줄에서 줄이고 전체는 title로 준다. */
export function SpotlightRow({ kind, title, note, warning, href, onNavigate }: { kind: string; title: string; note?: string | undefined; warning?: string | undefined; href: string; onNavigate?: MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <li>
      <a className={rowClass} href={href} onClick={onNavigate}>
        <span className="w-12 flex-none text-sm font-semibold text-turn-inverse">{kind}</span>
        {note ? (
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium underline-offset-2 group-hover:underline" title={title}>{title}</span>
            <span className="flex flex-wrap gap-x-2 text-xs">
              {warning ? <strong className="font-semibold text-turn-inverse">{warning}</strong> : null}
              {note}
            </span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium underline-offset-2 group-hover:underline" title={title}>
            {title}
          </span>
        )}
        <ChevronRight className="size-4 flex-none opacity-60" aria-hidden="true" />
      </a>
    </li>
  );
}

/** 상자의 마지막 줄. 보이지 않은 나머지가 있는 화면으로 간다. */
export function SpotlightMore({ href, onNavigate, children }: { href: string; onNavigate?: MouseEventHandler<HTMLAnchorElement>; children: ReactNode }) {
  return (
    <li>
      <a className={cx(rowClass, 'text-sm')} href={href} onClick={onNavigate}>
        <span className="min-w-0 flex-1 underline-offset-2 group-hover:underline">{children}</span>
        <ChevronRight className="size-4 flex-none opacity-60" aria-hidden="true" />
      </a>
    </li>
  );
}
