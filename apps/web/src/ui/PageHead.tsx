import type { ReactNode } from 'react';

/**
 * 모든 화면이 같은 자리에 두는 제목 줄: 큰 제목, 그 옆의 보기 전환이나 표시, 오른쪽 끝의 주요 동작.
 * silent는 제목을 화면 읽기 프로그램에만 읽힌다. 메뉴가 지금 화면을 이미 알리고, 제목 줄의 높이만큼 내용을 더 보여야 하는 요약 화면에만 쓴다.
 */
export function PageHead({ title, silent = false, children, actions }: { title: string; silent?: boolean; children?: ReactNode; actions?: ReactNode }) {
  if (silent) return <h1 className="sr-only">{title}</h1>;
  return (
    <div className="flex min-h-ctl-lg flex-wrap items-center gap-x-4 gap-y-2">
      <h1 className="text-xl leading-tight font-semibold text-text">{title}</h1>
      {children}
      {actions === undefined || actions === null ? null : <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/** 제목 바로 아래의 값 한 줄: 상태, 지금 단계, 책임자, 마감, 우선순위. 좁은 화면에서 세부 정보 칸을 펼치지 않아도 보이게 한다. 넘치면 줄을 바꾼다. */
export function PageFacts({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-2">{children}</div>;
}
