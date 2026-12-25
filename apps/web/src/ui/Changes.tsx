import type { ReactNode } from 'react';
import { AiMark, Avatar } from './Avatar.js';
import { cx } from './cx.js';

/** 바뀐 것의 기록을 최근 것부터 줄지어 보인다. 패널 안에 여백 없이(flush) 둔다. ordered는 순서가 뜻이 있는 이력이다. */
export function Entries({ ordered = false, children }: { ordered?: boolean; children: ReactNode }) {
  const List = ordered ? 'ol' : 'ul';
  return <List className="flex flex-col divide-y divide-line">{children}</List>;
}

/**
 * 기록 한 건: 앞의 칩(tag), 한 사람(who), 덧붙임(extra), 오른쪽 끝의 날짜(at은 기계가 읽는 값, time은 보이는 글),
 * 그 아래에 바뀐 항목과 단추(children). 한 사람이 AI 팀원이면 kind를 ai로 준다. 이름 앞에 AI 아바타를, 뒤에 AI 표시를 붙인다.
 */
export function Entry({ tag, who, kind = 'person', extra, at, time, children }: { tag?: ReactNode; who: string; kind?: 'person' | 'ai'; extra?: ReactNode; at: string; time: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-2">
        {tag}
        {kind === 'ai' ? <Avatar name={who} kind="ai" /> : null}
        <strong className="font-semibold text-text">{who}</strong>
        {kind === 'ai' ? <AiMark /> : null}
        {extra === undefined || extra === null ? null : <span>{extra}</span>}
        <time className="ml-auto text-xs text-text-3" dateTime={at}>
          {time}
        </time>
      </p>
      {children}
    </li>
  );
}

/**
 * 사람이 적은 말(요청하는 이유, 처리하며 남긴 말). 적은 그대로 줄을 바꿔 보인다. by는 그 위에 적는 한 줄(누가 처리했는지)이다.
 * 처리한 쪽이 AI 팀원이면 kind를 ai로 준다. 그 줄 뒤에 AI 표시를 붙인다.
 */
export function Remark({ by, kind = 'person', children }: { by?: string; kind?: 'person' | 'ai'; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {by === undefined ? null : (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-2">
          {by}
          {kind === 'ai' ? <AiMark /> : null}
        </p>
      )}
      {children === undefined || children === null ? null : <p className="text-base leading-normal wrap-anywhere whitespace-pre-wrap text-text">{children}</p>}
    </div>
  );
}

/** 바뀐 항목의 목록. */
export function ChangeList({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col gap-1.5 text-sm">{children}</ul>;
}

const valueClass = 'wrap-anywhere whitespace-pre-wrap';
const fromClass = 'text-text-3 line-through';
const toClass = 'font-medium text-text no-underline';
const boxClass = 'block rounded-md px-3 py-2 leading-normal shadow-line';

/**
 * 바뀐 항목 하나: 항목 이름(label), 이전 값(from)과 새 값(to). from이 없으면 새 값만 보인다.
 * toLabel은 화살표 대신 화면 읽기 프로그램이 읽는 말이다.
 * fold를 주면 긴 글이므로 그 말을 눌러 펼쳐 본다. long은 긴 글을 이름 아래에 넓게 놓는다.
 */
export function Change({ label, from, to, toLabel, fold, long = false }: { label: string; from?: string | undefined; to: string; toLabel: string; fold?: string | undefined; long?: boolean }) {
  const stacked = long || fold !== undefined;
  const values = stacked ? (
    <span className="flex flex-col gap-2">
      {from === undefined ? null : (
        <>
          <del className={cx(valueClass, boxClass, 'text-text-3')}>{from}</del>
          <span className="sr-only">{toLabel}</span>
        </>
      )}
      <ins className={cx(valueClass, boxClass, 'text-text no-underline')}>{to}</ins>
    </span>
  ) : (
    <span className="min-w-0">
      {from === undefined ? null : (
        <>
          <del className={cx(valueClass, fromClass)}>{from}</del>
          <span className="text-text-3" aria-hidden="true">
            {' → '}
          </span>
          <span className="sr-only">{toLabel}</span>
        </>
      )}
      <ins className={cx(valueClass, toClass)}>{to}</ins>
    </span>
  );
  return (
    <li className={cx('flex gap-2', long && 'flex-col gap-1')}>
      <span className={cx('text-text-3', !long && 'w-1/4 flex-none')}>{label}</span>
      {fold === undefined ? (
        values
      ) : (
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer rounded-sm text-text-2 outline-accent focus-visible:outline-2 focus-visible:outline-offset-2">{fold}</summary>
          <div className="mt-2">{values}</div>
        </details>
      )}
    </li>
  );
}
