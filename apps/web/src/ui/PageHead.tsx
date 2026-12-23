import type { ReactNode } from 'react';

/** 모든 화면이 같은 자리에 두는 제목 줄: 큰 제목, 그 옆의 보기 전환이나 표시, 오른쪽 끝의 주요 동작. */
export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-ctl-lg flex-wrap items-center gap-x-4 gap-y-2">
      <h1 className="text-xl leading-tight font-semibold text-text">{title}</h1>
      {children}
      {actions === undefined || actions === null ? null : <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  );
}
