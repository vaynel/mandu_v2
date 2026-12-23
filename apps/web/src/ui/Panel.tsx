import type { ReactNode } from 'react';
import { cx } from './cx.js';

/**
 * 화면 안의 한 묶음. 제목과 오른쪽의 짧은 설명, 그 아래 내용으로 이루어진다. flush는 표처럼 안쪽 여백 없이 붙이는 내용이다.
 * action은 제목 줄 오른쪽 끝의 단추(고치기), footer는 선 아래에 따로 두는 내용(더하는 입력란)이다.
 */
export function Panel({ id, title, note, action, footer, flush = false, children }: { id: string; title: string; note?: ReactNode; action?: ReactNode; footer?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl bg-surface shadow-card" aria-labelledby={id}>
      <header className="flex min-h-touch items-center gap-2 border-b border-line px-4 py-2">
        <h2 id={id} className="flex-none text-base font-semibold whitespace-nowrap text-text">
          {title}
        </h2>
        {note === undefined || note === null ? null : <span className="ml-auto min-w-0 text-right text-xs text-text-3">{note}</span>}
        {action === undefined || action === null ? null : <div className={cx('flex flex-none items-center gap-2', (note === undefined || note === null) && 'ml-auto')}>{action}</div>}
      </header>
      <div className={cx(!flush && 'p-4')}>{children}</div>
      {footer === undefined || footer === null ? null : <div className="border-t border-line p-4">{footer}</div>}
    </section>
  );
}
