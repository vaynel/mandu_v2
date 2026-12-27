import { type ReactNode, useEffect, useRef } from 'react';
import { cx, focusClass } from './cx.js';

export interface TabItem<K extends string> {
  key: K;
  label: string;
  /** 0이면 숫자를 보이지 않는다. */
  count?: number;
  /** 사람이 확인할 것이 있으면 숫자를 사람 차례의 색으로 보인다. */
  alert?: boolean;
}

/** 한 화면의 내용을 나눠 보는 탭. 좌우 화살표로 옮긴다. 탭의 내용은 id가 `${id}-${key}-panel`인 곳에 둔다. 탭이 많아 옆으로 밀리면 고른 탭이 보이는 자리로 민다. action은 줄의 오른쪽 끝에 두는 단추나 링크(모두 보기)다. */
export function Tabs<K extends string>({ id, label, items, active, action, onChange }: { id: string; label: string; items: Array<TabItem<K>>; active: K; action?: ReactNode; onChange(key: K): void }) {
  const list = useRef<HTMLDivElement>(null);
  // 처음 그릴 때와 고른 탭이 바뀔 때, 고른 탭이 옆으로 미는 영역 밖에 걸쳐 있으면 안으로 옮긴다. 화면 전체는 움직이지 않는다.
  useEffect(() => {
    const box = list.current;
    const tab = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (box === null || box === undefined || tab === null || tab === undefined) return;
    const [outer, inner] = [box.getBoundingClientRect(), tab.getBoundingClientRect()];
    if (inner.left < outer.left) box.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.right) box.scrollLeft += inner.right - outer.right;
  }, [active, items.length]);
  const tabs = (
    <div ref={list} className={cx('flex gap-1 overflow-x-auto', action === undefined ? 'border-b border-line' : 'min-w-0 flex-1')} role="tablist" aria-label={label}>
      {items.map((item) => {
        const selected = item.key === active;
        return (
          <button
            key={item.key}
            id={`${id}-${item.key}`}
            className={cx('-mb-px inline-flex h-ctl-lg flex-none cursor-pointer items-center gap-1.5 border-b-2 px-3 text-base whitespace-nowrap pointer-coarse:h-touch', selected ? 'border-text font-semibold text-text' : 'border-transparent text-text-2 hover:text-text', focusClass)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${id}-${item.key}-panel`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.key)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              event.preventDefault();
              const at = items.findIndex((other) => other.key === active);
              const to = items[(at + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length]!;
              onChange(to.key);
              document.getElementById(`${id}-${to.key}`)?.focus();
            }}
          >
            {item.label}
            {item.count === undefined || item.count === 0 ? null : (
              <span className={cx('min-w-5 rounded-full px-1.5 text-center text-xs leading-normal font-medium', item.alert === true ? 'bg-turn-bg text-turn' : 'bg-sunken text-text-2')}>{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
  if (action === undefined) return tabs;
  return (
    <div className="flex items-center gap-2 border-b border-line">
      {tabs}
      {action}
    </div>
  );
}
