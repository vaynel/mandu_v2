import type { MouseEvent, ReactNode } from 'react';
import { cx, focusClass, touchAreaClass } from './cx.js';

export interface SegmentedItem {
  href: string;
  label: string;
  icon?: ReactNode;
  current: boolean;
}

/** 같은 내용을 다른 모양으로 보는 전환(칸반, 목록, 달력). 주소가 바뀌므로 링크로 만든다. */
export function Segmented({ label, items, onNavigate }: { label: string; items: SegmentedItem[]; onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <nav className="inline-flex flex-none gap-0.5 rounded-lg bg-sunken p-0.5" aria-label={label}>
      {items.map((item) => (
        <a
          key={item.href}
          className={cx('flex h-ctl-sm items-center gap-1.5 rounded-md px-2 text-sm pointer-coarse:h-ctl-lg pointer-coarse:px-3 transition-colors duration-150 ease-out', item.current ? 'bg-surface font-medium text-text shadow-card' : 'text-text-2 hover:text-text', touchAreaClass, focusClass)}
          href={item.href}
          aria-current={item.current ? 'page' : undefined}
          onClick={onNavigate}
        >
          {item.icon}
          {item.label}
        </a>
      ))}
    </nav>
  );
}
