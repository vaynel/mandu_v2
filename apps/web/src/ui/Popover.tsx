import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { IconButton } from './IconButton.js';

/** 아이콘 단추를 누르면 그 아래에 뜨는 작은 창. 바깥을 누르거나 Esc를 누르면 닫힌다. */
export function Popover({ label, icon, badge = false, children }: { label: string; icon: ReactNode; badge?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div className="relative flex-none" ref={root}>
      <IconButton label={label} badge={badge} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((value) => !value)}>
        {icon}
      </IconButton>
      {open ? (
        <div id={id} className="absolute top-full right-0 z-30 mt-1.5 w-screen max-w-search rounded-xl bg-surface text-sm text-text-2 shadow-float" role="dialog" aria-label={label}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
