import { cx, focusClass } from './cx.js';

export interface TabItem<K extends string> {
  key: K;
  label: string;
  /** 0이면 숫자를 보이지 않는다. */
  count?: number;
  /** 사람이 확인할 것이 있으면 숫자를 사람 차례의 색으로 보인다. */
  alert?: boolean;
}

/** 한 화면의 내용을 나눠 보는 탭. 좌우 화살표로 옮긴다. 탭의 내용은 id가 `${id}-${key}-panel`인 곳에 둔다. */
export function Tabs<K extends string>({ id, label, items, active, onChange }: { id: string; label: string; items: Array<TabItem<K>>; active: K; onChange(key: K): void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label={label}>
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
}
