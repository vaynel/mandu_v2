import { cx } from './cx.js';

export interface TrackStep {
  key: string;
  name: string;
  state: 'done' | 'now' | 'next';
  /** 판단 단계(리뷰, 승인). 마름모로 그리고, 지금 단계이면 사람 차례의 색을 쓴다. */
  gate: boolean;
  /** 화면 읽기 프로그램이 읽는 말. before는 상태("현재: "), after는 판단 단계라는 덧붙임이다. */
  before: string;
  after?: string | undefined;
}

/** 카드의 단계 줄: 이전, 현재, 다음 세 단계를 점과 선으로 잇는다. 끝난 단계와 지금 단계는 채우고 남은 단계는 선으로 그린다. */
export function Track({ label, steps }: { label: string; steps: TrackStep[] }) {
  return (
    <ol className="flex min-w-0" aria-label={label} data-testid="track">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        const turn = step.gate && step.state === 'now';
        return (
          <li key={step.key} className={cx('flex min-w-0 flex-col gap-1', last ? 'max-w-1/3 flex-none' : 'flex-1 pr-2')}>
            <span className="flex h-3 items-center gap-1.5 pl-0.5" aria-hidden="true">
              <span
                className={cx(
                  'size-2 flex-none',
                  step.gate ? 'rotate-45 rounded-xs' : 'rounded-full',
                  step.state === 'done' && 'bg-mark',
                  step.state === 'now' && (turn ? 'bg-turn ring-2 ring-turn/20' : 'bg-text ring-2 ring-text/15'),
                  step.state === 'next' && 'border border-mark bg-surface',
                )}
              />
              {last ? null : <span className={cx('min-w-0 flex-1', step.state === 'done' ? 'h-px bg-mark' : 'border-t border-dashed border-mark')} />}
            </span>
            <span className={cx('truncate text-xs leading-snug', step.state === 'now' ? (turn ? 'font-semibold text-turn' : 'font-semibold text-text') : 'text-text-3')}>
              <span className="sr-only">{step.before}</span>
              {step.name}
              {step.after === undefined ? null : <span className="sr-only">{step.after}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
