import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { cx, focusClass } from './cx.js';

/** 넓은 화면(lg 이상)인지. 값은 theme.css의 --breakpoint-lg와 같다. */
const WIDE = '(min-width: 1180px)';

function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return wide;
}

/**
 * 접어 두는 패널. 넓은 화면에서는 늘 펼쳐 두고, 좁은 화면에서는 제목과 값 한 줄(facts)만 보이다가 누르면 펼친다.
 * 펼치면 같은 값이 아래에 있으므로 facts를 감춘다. footer는 선 아래에 따로 두는 단추들이다.
 */
export function Fold({ id, title, facts, footer, children }: { id: string; title: string; facts: ReactNode; footer?: ReactNode; children: ReactNode }) {
  const wide = useWide();
  const [open, setOpen] = useState(false);
  return (
    <section className="min-w-0 rounded-xl bg-surface shadow-card" aria-labelledby={id}>
      <details className="group" open={wide || open} onToggle={(event) => (wide ? undefined : setOpen(event.currentTarget.open))}>
        <summary
          className={cx('flex min-h-touch cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-4 py-2 no-marker lg:cursor-default', focusClass)}
          tabIndex={wide ? -1 : undefined}
          onClick={(event) => {
            if (wide) event.preventDefault();
          }}
        >
          <h2 id={id} className="text-base font-semibold text-text">
            {title}
          </h2>
          <ChevronDown className="size-4 flex-none text-text-3 transition-transform duration-150 ease-out group-open:rotate-180 lg:hidden" aria-hidden="true" />
          <span className="ml-auto flex flex-wrap justify-end gap-x-3 gap-y-1 text-sm font-medium text-text group-open:hidden">{facts}</span>
        </summary>
        <div className="border-t border-line p-4">{children}</div>
        {footer === undefined || footer === null ? null : <div className="border-t border-line p-4">{footer}</div>}
      </details>
    </section>
  );
}
