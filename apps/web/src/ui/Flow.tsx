import { useEffect, useId, useRef } from 'react';
import { cx, focusClass } from './cx.js';

export interface FlowStep {
  key: string;
  name: string;
  /** step은 작업(사각형), gate는 판단(마름모). */
  shape: 'step' | 'gate';
  state: 'done' | 'now' | 'next';
  /** 판단 단계에서 수정 요청이나 반려가 나오면 돌아가는 단계의 번호(1부터). */
  backTo: number | null;
  /** 돌아가는 길 위에 적는 말. */
  backLabel?: string;
  /** 그림 대신 읽는 한 줄: 이름과 상태. */
  text: string;
}

const DX = 132;
const X0 = 64;
const Y = 92;
const HEIGHT = 150;
const SIZE = { step: [46, 18], gate: [52, 26], end: [30, 16] } as const;

/* 끝난 단계와 지금 단계는 채우고 남은 단계는 선으로 그린다. 작업은 회색과 검정, 판단은 사람 차례의 색, 완료는 통과의 색이다. */
const SHAPE_CLASS = {
  step: { done: 'fill-sunken stroke-line-strong', now: 'fill-inverse stroke-inverse', next: 'fill-surface stroke-mark' },
  gate: { done: 'fill-turn-bg stroke-turn/40', now: 'fill-turn stroke-turn', next: 'fill-surface stroke-turn/60' },
} as const;
const TEXT_CLASS = {
  step: { done: 'fill-text-2', now: 'fill-on-inverse font-semibold', next: 'fill-text-3' },
  gate: { done: 'fill-turn', now: 'fill-on-inverse font-semibold', next: 'fill-text-3' },
} as const;
const labelClass = 'font-sans text-xs font-medium';
const dashClass = 'stroke-mark';

/**
 * 업무 흐름도. 사각형은 작업, 마름모는 판단(리뷰, 승인), 점선은 판단에서 수정 요청이나 반려가 나왔을 때 돌아가는 단계다.
 * 좁은 화면에서는 옆으로 밀어 보고, 지금 단계(focus 번째, 0부터)가 가운데 오도록 옮겨 둔다. 같은 내용을 글로도 읽을 수 있게 목록을 함께 둔다.
 */
export function Flow({ label, alt, steps, end, focus }: { label: string; alt: string; steps: FlowStep[]; end: { name: string; done: boolean }; focus: number }) {
  const id = useId();
  const x = (index: number) => X0 + index * DX;
  const width = X0 * 2 + steps.length * DX;

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    if (box === null || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = ((X0 + focus * DX) / width) * box.scrollWidth - box.clientWidth / 2;
  }, [focus, width]);

  return (
    <div className={cx('overflow-x-auto overscroll-x-contain rounded-b-xl', focusClass)} ref={scroller} tabIndex={0} role="group" aria-label={label}>
      <svg className="block max-w-none flex-none" width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={alt}>
        <defs>
          <marker id={`${id}-done`} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8Z" className="fill-text-2" />
          </marker>
          <marker id={`${id}-next`} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8Z" className="fill-mark" />
          </marker>
        </defs>
        {/* 수정 요청이나 반려 시 돌아가는 단계: 판단 단계 위에서 앞 단계 위로 굽은 점선 */}
        {steps.map((step, index) => {
          if (step.shape !== 'gate' || step.backTo === null) return null;
          const from = x(index);
          const to = x(step.backTo - 1) + 14;
          const top = Y - (index - (step.backTo - 1) > 1 ? 68 : 50);
          const r = 8;
          return (
            <g key={`back-${step.key}`}>
              <path
                className={dashClass}
                fill="none"
                strokeWidth="1.5"
                strokeDasharray="2 4"
                strokeLinecap="round"
                d={`M${from} ${Y - SIZE.gate[1]}V${top + r}Q${from} ${top} ${from - r} ${top}H${to + r}Q${to} ${top} ${to} ${top + r}V${Y - SIZE.step[1] - 4}`}
                markerEnd={`url(#${id}-next)`}
              />
              <text className="fill-text-3 font-sans text-xs" textAnchor="middle" x={(from + to) / 2} y={top - 6}>
                {step.backLabel}
              </text>
            </g>
          );
        })}
        {/* 앞으로 가는 길 */}
        {[...steps, null].map((step, index) => {
          if (index === 0) return null;
          const before = steps[index - 1]!;
          const done = before.state === 'done';
          const x1 = x(index - 1) + SIZE[before.shape][0];
          const x2 = x(index) - (step === null ? SIZE.end[0] : SIZE[step.shape][0]) - 3;
          return <path key={`edge-${index}`} className={cx(done ? 'stroke-text-2' : dashClass)} fill="none" strokeWidth="1.5" strokeDasharray={done ? undefined : '4 4'} d={`M${x1} ${Y}H${x2}`} markerEnd={`url(#${id}-${done ? 'done' : 'next'})`} />;
        })}
        {steps.map((step, index) => {
          const [w, h] = SIZE[step.shape];
          const shapeClass = SHAPE_CLASS[step.shape][step.state];
          const dash = step.state === 'next' ? '4 3' : undefined;
          return (
            <g key={step.key}>
              {step.shape === 'gate' ? (
                <path className={shapeClass} strokeWidth="1.5" strokeLinejoin="round" strokeDasharray={dash} d={`M${x(index) - w} ${Y}L${x(index)} ${Y - h}L${x(index) + w} ${Y}L${x(index)} ${Y + h}Z`} />
              ) : (
                <rect className={shapeClass} strokeWidth="1.5" strokeDasharray={dash} x={x(index) - w} y={Y - h} width={w * 2} height={h * 2} rx="8" />
              )}
              <text className={cx(labelClass, TEXT_CLASS[step.shape][step.state])} textAnchor="middle" x={x(index)} y={Y + 4}>
                {step.name}
              </text>
            </g>
          );
        })}
        <g>
          <rect
            className={cx(end.done ? 'fill-ok-bg stroke-ok' : 'fill-surface stroke-mark')}
            strokeWidth="1.5"
            strokeDasharray={end.done ? undefined : '4 3'}
            x={x(steps.length) - SIZE.end[0]}
            y={Y - SIZE.end[1]}
            width={SIZE.end[0] * 2}
            height={SIZE.end[1] * 2}
            rx={SIZE.end[1]}
          />
          <text className={cx(labelClass, end.done ? 'fill-ok font-semibold' : 'fill-text-3')} textAnchor="middle" x={x(steps.length)} y={Y + 4}>
            {end.name}
          </text>
        </g>
      </svg>
      <ol className="sr-only">
        {steps.map((step) => (
          <li key={step.key}>{step.text}</li>
        ))}
      </ol>
    </div>
  );
}

/** 흐름도의 모양이 뜻하는 것. 패널의 제목 줄에 둔다. 좁은 화면에서는 감춘다. */
export function FlowLegend({ step, gate, back }: { step: string; gate: string; back: string }) {
  const itemClass = 'inline-flex items-center gap-1.5';
  return (
    <span className="hidden items-center gap-4 text-xs text-text-3 md:flex" aria-hidden="true">
      <span className={itemClass}>
        <i className="size-2 flex-none rounded-xs border border-text-2" />
        {step}
      </span>
      <span className={itemClass}>
        <i className="size-2 flex-none rotate-45 border border-turn" />
        {gate}
      </span>
      <span className={itemClass}>
        <i className="w-4 flex-none border-t border-dashed border-mark" />
        {back}
      </span>
    </span>
  );
}
