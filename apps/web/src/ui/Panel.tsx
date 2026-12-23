import type { ReactNode } from 'react';
import { cx } from './cx.js';

/** 화면 안의 한 묶음. 제목과 오른쪽의 짧은 설명, 그 아래 내용으로 이루어진다. flush는 표처럼 안쪽 여백 없이 붙이는 내용이다. */
export function Panel({ id, title, note, flush = false, children }: { id: string; title: string; note?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl bg-surface shadow-card" aria-labelledby={id}>
      <header className="flex min-h-touch items-center gap-2 border-b border-line px-4 py-2">
        <h2 id={id} className="text-base font-semibold text-text">
          {title}
        </h2>
        {note === undefined || note === null ? null : <span className="ml-auto text-xs text-text-3">{note}</span>}
      </header>
      <div className={cx(!flush && 'p-4')}>{children}</div>
    </section>
  );
}
