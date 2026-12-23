import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { cx, focusClass } from './cx.js';

/**
 * 단추 아래에 뜨는 메뉴. 여는 단추와 함께 relative인 요소 안에 둔다. align은 어느 쪽 끝을 맞출지다.
 * 여는 단추에는 aria-controls로 이 메뉴의 id를 준다. 메뉴는 그것으로 여는 단추를 찾는다.
 * 열리면 첫 줄이 포커스를 받고, 위아래 화살표로 옮기며(끝에서 처음으로 돈다) Home과 End는 처음과 끝으로 간다.
 * Esc를 누르면 onClose를 부르고 여는 단추로 포커스를 돌려준다. 바깥을 누르거나 포커스가 메뉴 밖으로 나가도 onClose를 부른다.
 */
export function Menu({ id, label, align = 'start', onClose, children }: { id: string; label: string; align?: 'start' | 'end'; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const menu = ref.current;
    if (menu === null) return;
    const opener = () => document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(id)}"]`);
    if (!menu.contains(document.activeElement)) menu.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      opener()?.focus();
      close.current();
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // 여는 단추를 누른 것은 그 단추가 스스로 닫는다.
      if (!menu.contains(target) && opener()?.contains(target) !== true) close.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [id]);

  return (
    <div
      ref={ref}
      id={id}
      className={cx('absolute top-full z-30 mt-1.5 flex min-w-touch flex-col rounded-xl bg-surface p-1 shadow-float', align === 'end' ? 'right-0' : 'left-0')}
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
        if (items.length === 0) return;
        const at = items.indexOf(document.activeElement as HTMLElement);
        const to = event.key === 'ArrowDown' ? (at + 1) % items.length : event.key === 'ArrowUp' ? (at + items.length - 1) % items.length : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
        if (to === -1) return;
        event.preventDefault();
        items[to]!.focus();
      }}
      onBlur={(event) => {
        // Tab으로 메뉴 밖의 요소로 나가면 닫는다. 여는 단추로 간 것은 그 단추가 닫는다.
        const next = event.relatedTarget;
        if (!(next instanceof Node) || event.currentTarget.contains(next)) return;
        if (next instanceof Element && next.getAttribute('aria-controls') === id) return;
        onClose();
      }}
    >
      {children}
    </div>
  );
}

/** 메뉴의 한 줄. checked를 주면 여럿 가운데 고른 것을 표시한다. 메뉴가 열리면 첫 줄이 포커스를 받는다. 다른 줄이 받아야 하면 그 줄에 autoFocus를 준다. */
export function MenuItem({ checked, danger = false, autoFocus = false, onSelect, children }: { checked?: boolean; danger?: boolean; autoFocus?: boolean; onSelect(): void; children: ReactNode }) {
  return (
    <button
      className={cx('flex h-ctl-lg w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm whitespace-nowrap hover:bg-sunken pointer-coarse:h-touch', danger ? 'text-stop' : 'text-text', focusClass)}
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      autoFocus={autoFocus}
      onClick={onSelect}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {checked === true ? <Check className="size-4 flex-none" aria-hidden="true" /> : null}
    </button>
  );
}
