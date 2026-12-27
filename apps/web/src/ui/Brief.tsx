import type { MouseEventHandler, ReactNode } from 'react';
import { cx, focusClass } from './cx.js';
import type { TagTone } from './Tag.js';

const DOT_CLASS: Record<TagTone, string> = {
  turn: 'bg-turn',
  ok: 'bg-ok',
  stop: 'bg-stop',
  line: 'border-2 border-mark',
  neutral: 'bg-mark',
};

/** 요약 화면의 한 묶음. 패널과 달리 상자가 없어 자리를 적게 쓴다. note는 제목 오른쪽 끝의 짧은 값이다. */
export function Brief({ id, title, note, children }: { id: string; title: string; note?: string | undefined; children: ReactNode }) {
  return (
    <section className="min-w-0" aria-labelledby={id}>
      <div className="flex items-baseline justify-between gap-3 pb-1 text-sm leading-tight">
        <h2 id={id} className="font-semibold text-text-2">
          {title}
        </h2>
        {note === undefined ? null : <span className="text-text-3">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** 짧은 줄의 목록. line은 맨 위에도 선을 긋는다(제목 바로 아래에 둘 때). */
export function BriefRows({ line = false, children }: { line?: boolean; children: ReactNode }) {
  return <ul className={cx('flex flex-col divide-y divide-line', line && 'border-t border-line')}>{children}</ul>;
}

/**
 * 한 줄: 제목과 오른쪽 끝의 짧은 값(end). 줄 전체가 링크다. 제목은 한 줄에서 줄이고 전체는 title로 준다.
 * state를 주면 두 줄이 된다: 앞에 점, 제목 아래에 상태의 이름과 설명(detail), 그 오른쪽 끝의 값(source).
 */
export function BriefRow({ title, end, state, href, onNavigate }: { title: string; end: string; state?: { tone: TagTone; name: string; detail: string; source: string }; href: string; onNavigate?: MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <li>
      <a className={cx('group flex flex-col justify-center rounded-sm pointer-coarse:min-h-touch', state === undefined ? 'min-h-10' : 'py-2', focusClass)} href={href} onClick={onNavigate}>
        <span className="flex items-center gap-3 leading-snug">
          {state === undefined ? null : <span className={cx('size-2 flex-none rounded-full', DOT_CLASS[state.tone])} aria-hidden="true" />}
          <span className={cx('min-w-0 flex-1 truncate text-base text-text underline-offset-2 group-hover:underline', state !== undefined && 'font-semibold')} title={title}>
            {title}
          </span>
          <span className="max-w-1/2 flex-none truncate text-sm text-text-3" title={end}>
            {end}
          </span>
        </span>
        {state === undefined ? null : (
          <span className="flex items-center gap-3 pl-5 text-sm leading-snug">
            <span className="min-w-0 flex-1 truncate text-text-2" title={`${state.name}, ${state.detail}`}>
              <span className={cx(state.tone === 'turn' && 'font-medium text-turn')}>{state.name}</span>, {state.detail}
            </span>
            <span className="flex-none text-text-3">{state.source}</span>
          </span>
        )}
      </a>
    </li>
  );
}
