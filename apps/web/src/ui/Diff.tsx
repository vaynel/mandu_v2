import type { ReactNode } from 'react';
import { cx } from './cx.js';

/** 바뀐 곳들을 위에서 아래로 늘어놓는다. */
export function Diff({ children }: { children: ReactNode }) {
  return <ol className="flex flex-col gap-5">{children}</ol>;
}

function Lines({ sign, label, lines, blank }: { sign: 'before' | 'after'; label: string; lines: string[]; blank: string }) {
  const Tag = sign === 'before' ? 'del' : 'ins';
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-sm text-text-3">{label}</p>
      <Tag className={cx('flex flex-col rounded-lg px-3 py-2 text-base leading-normal no-underline', sign === 'before' ? 'bg-stop-bg text-stop' : 'bg-ok-bg text-ok')}>
        {lines.map((line, index) => (
          <span key={index} className="flex min-w-0 gap-2">
            <span className="flex-none font-mono select-none" aria-hidden="true">
              {sign === 'before' ? '-' : '+'}
            </span>
            {line.trim() === '' ? <span className="text-sm">{blank}</span> : <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{line}</span>}
          </span>
        ))}
      </Tag>
    </div>
  );
}

/**
 * 바뀐 곳 하나: 어디인지(where), 변경 전의 줄(from)과 변경 후의 줄(to). 빈 목록이면 그쪽은 그리지 않는다.
 * 줄마다 앞에 -와 +를 적고 묶음마다 이름(fromLabel, toLabel)을 붙여, 색을 보지 못해도 구분한다. blank는 빈 줄 자리에 적는 말이다.
 */
export function DiffPart({ where, from, to, fromLabel, toLabel, blank }: { where?: string; from: string[]; to: string[]; fromLabel: string; toLabel: string; blank: string }) {
  return (
    <li className="flex min-w-0 flex-col gap-3">
      {where === undefined ? null : <p className="text-sm font-medium text-text">{where}</p>}
      {from.length === 0 ? null : <Lines sign="before" label={fromLabel} lines={from} blank={blank} />}
      {to.length === 0 ? null : <Lines sign="after" label={toLabel} lines={to} blank={blank} />}
    </li>
  );
}
