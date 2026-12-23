import type { ReactNode } from 'react';

/**
 * 패널 안의 작은 묶음. 작은 제목과 그 옆의 개수(count), 오른쪽 끝의 단추(action), 아래의 내용으로 이루어진다.
 * 화면 읽기 프로그램에는 제목을 이름으로 가진 영역으로 읽힌다.
 */
export function Part({ id, title, count, action, children }: { id: string; title: string; count?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-labelledby={id}>
      <header className="flex min-h-ctl-xs flex-wrap items-center gap-2">
        <h3 id={id} className="text-xs leading-tight font-semibold text-text-3">
          {title}
        </h3>
        {count}
        {action === undefined || action === null ? null : <div className="ml-auto flex items-center gap-2">{action}</div>}
      </header>
      {children}
    </section>
  );
}
