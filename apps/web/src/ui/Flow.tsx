import { type ReactNode, useEffect, useId, useRef } from 'react';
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
  /** 그림 대신 읽는 한 줄: 이름과 상태. 단계를 고르는 단추의 이름이 된다. */
  text: string;
}

// 그림 안에서만 긴 이름을 줄인다. 단계 단추와 펼친 정보에는 전체 이름을 쓴다.
function shortName(name: string): string {
  let units = 0;
  const result: string[] = [];
  for (const char of name) {
    units += /[a-z0-9 ]/.test(char) ? 1 : 2;
    if (units > 12) return result.slice(0, -1).join('') + '…';
    result.push(char);
  }
  return result.join('');
}

const DX = 132;
const X0 = 64;
const Y = 94;
const HEIGHT = 156;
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
/* 고른 단계: 모양 둘레에 선을 두르고 아래의 단계 정보까지 선을 잇는다. */
const pickClass = 'stroke-text';
const PICK = { step: [4, 4], gate: [7, 3.5] } as const;

/**
 * 업무 흐름도. 사각형은 작업, 마름모는 판단(리뷰, 승인), 점선은 판단에서 수정 요청이나 반려가 나왔을 때 돌아가는 단계다.
 * 좁은 화면에서는 옆으로 밀어 보고, 지금 단계(focus 번째, 0부터)가 가운데 오도록 옮겨 둔다.
 * 단계마다 그림 위에 단추가 있어 누르거나 키보드로 고른다(selected는 고른 단계의 key, 다시 고르면 onSelect가 같은 key로 불린다).
 * 고른 단계의 정보(FlowDetail)는 children으로 받아 그림 바로 아래에 펼친다. detailId는 그 정보의 id다.
 */
export function Flow({
  label,
  alt,
  steps,
  end,
  focus,
  selected,
  onSelect,
  detailId,
  children,
}: {
  label: string;
  alt: string;
  steps: FlowStep[];
  end: { name: string; done: boolean };
  focus: number;
  selected: string | null;
  onSelect(key: string): void;
  detailId: string;
  children?: ReactNode;
}) {
  const id = useId();
  const x = (index: number) => X0 + index * DX;
  const width = X0 * 2 + steps.length * DX;

  // 같은 높이에서 겹치는 되돌림은 선택한 판단을 우선해 한 경로만 보여 준다.
  const returns = steps.map((step, index) => {
    if (step.backTo === null) return null;
    return { left: step.backTo - 1, right: index, top: Y - (index === step.backTo ? 50 : 68) };
  });
  const selectedIndex = steps.findIndex(s => s.key === selected);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    if (box === null || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = ((X0 + focus * DX) / width) * box.scrollWidth - box.clientWidth / 2;
  }, [focus, width]);

  return (
    <div className="flex min-w-0 flex-col">
      <div className="overflow-x-auto overscroll-x-contain" ref={scroller} role="group" aria-label={label}>
        <div className="relative w-max">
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
              const path = returns[index]!;
              const { top } = path;
              if (index !== selectedIndex && returns.some((other, i) =>
                other && (i === selectedIndex || i < index) && other.top === top && other.left < index && other.right > path.left,
              )) return null;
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
                  {step.key === selected ? <Pick shape={step.shape} x={x(index)} /> : null}
                  {step.shape === 'gate' ? (
                    <path className={shapeClass} strokeWidth="1.5" strokeLinejoin="round" strokeDasharray={dash} d={`M${x(index) - w} ${Y}L${x(index)} ${Y - h}L${x(index) + w} ${Y}L${x(index)} ${Y + h}Z`} />
                  ) : (
                    <rect className={shapeClass} strokeWidth="1.5" strokeDasharray={dash} x={x(index) - w} y={Y - h} width={w * 2} height={h * 2} rx="8" />
                  )}
                  <text className={cx(labelClass, TEXT_CLASS[step.shape][step.state])} textAnchor="middle" x={x(index)} y={Y + 4}>
                    {shortName(step.name)}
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
          {/* 단계를 고르는 단추. 그림의 단계마다 같은 자리에 겹쳐 둔다. 칸의 폭은 단계 사이의 거리와 같고, 마지막 칸은 완료의 자리다. */}
          <ol className="absolute inset-y-0 -inset-x-0.5 flex">
            {steps.map((step) => (
              <li key={step.key} className="relative flex-1">
                <button
                  type="button"
                  className={cx('absolute inset-x-1 top-16 bottom-8 cursor-pointer touch-manipulation rounded-lg hover:bg-inverse/5 active:bg-inverse/10', focusClass)}
                  title={step.name}
                  aria-label={step.text}
                  aria-expanded={step.key === selected}
                  aria-controls={step.key === selected ? detailId : undefined}
                  onClick={() => onSelect(step.key)}
                />
              </li>
            ))}
            <li className="flex-1" aria-hidden="true" />
          </ol>
        </div>
      </div>
      {children}
    </div>
  );
}

const MARK_CLASS = { done: 'bg-mark', now: 'bg-text ring-2 ring-text/15', turn: 'bg-turn ring-2 ring-turn/20', next: 'border border-mark bg-surface' } as const;
const lineClass = (solid: boolean) => cx('min-w-0 flex-1', solid ? 'h-px bg-mark' : 'border-t border-dashed border-mark');

/**
 * 한 줄에 다 들어오는 흐름. 좁은 화면에서 흐름도 대신 쓴다. 옆으로 밀지 않아도 모든 단계와 완료가 보인다.
 * 단계 줄(Track)과 같은 말을 쓴다: 원은 작업, 마름모는 판단, 채움은 끝남과 현재, 빈 것은 예정. 지금인 판단 단계는 사람 차례의 색이다.
 * 단계를 누르면 onSelect를 부르고 고른 단계의 정보(FlowDetail)를 children으로 받아 바로 아래에 펼친다.
 * 돌아가는 길(점선)은 그리지 않으므로 고른 단계의 정보에 글로 적는다. alt는 줄 전체를 읽는 한 줄이다.
 */
export function FlowLine({ label, alt, steps, end, selected, onSelect, detailId, children }: { label: string; alt: string; steps: FlowStep[]; end: { name: string; done: boolean }; selected: string | null; onSelect(key: string): void; detailId: string; children?: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl bg-surface shadow-card" aria-label={label}>
      <ol className={cx(steps.length > 7 ? 'grid grid-cols-5' : 'flex')} aria-label={alt}>
        {[...steps, null].map((step, index) => {
          const state = step === null ? (end.done ? 'done' : 'next') : step.state;
          const gate = step?.shape === 'gate';
          const turn = gate && state === 'now';
          const mark = turn ? ('turn' as const) : state;
          const inner = (
            <>
              <span className="flex h-4 w-full items-center" aria-hidden="true">
                <span className={cx(lineClass(state !== 'next'), index === 0 && 'invisible')} />
                {step === null ? (
                  <span className={cx('size-3 flex-none rounded-full', end.done ? 'bg-ok' : 'border border-dashed border-mark bg-surface')} />
                ) : (
                  <span className={cx('size-3 flex-none', gate ? 'rotate-45 rounded-xs' : 'rounded-full', MARK_CLASS[mark])} />
                )}
                <span className={cx(lineClass(state === 'done'), step === null && 'invisible')} />
              </span>
              <span className={cx('line-clamp-2 w-full px-0.5 text-center text-2xs leading-tight wrap-anywhere', step === null && end.done ? 'font-semibold text-ok' : state === 'now' ? (turn ? 'font-semibold text-turn' : 'font-semibold text-text') : 'text-text-3')}>{step?.name ?? end.name}</span>
            </>
          );
          return (
            <li key={step?.key ?? 'end'} className="flex min-w-0 flex-1 basis-0">
              {step === null ? (
                <span className="flex w-full flex-col items-center gap-1 py-2">{inner}</span>
              ) : (
                <button
                  type="button"
                  className={cx('flex min-h-touch w-full cursor-pointer touch-manipulation flex-col items-center gap-1 rounded-xl py-2 hover:bg-sunken aria-expanded:bg-sunken', focusClass)}
                  title={step.name}
                  aria-label={step.text}
                  aria-expanded={step.key === selected}
                  aria-controls={step.key === selected ? detailId : undefined}
                  onClick={() => onSelect(step.key)}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {children}
    </section>
  );
}

/** 고른 단계에 두르는 선과, 아래의 단계 정보로 잇는 선. */
function Pick({ shape, x }: { shape: FlowStep['shape']; x: number }) {
  const w = SIZE[shape][0] + PICK[shape][0];
  const h = SIZE[shape][1] + PICK[shape][1];
  return (
    <>
      {shape === 'gate' ? (
        <path className={pickClass} fill="none" strokeWidth="1.5" strokeLinejoin="round" d={`M${x - w} ${Y}L${x} ${Y - h}L${x + w} ${Y}L${x} ${Y + h}Z`} />
      ) : (
        <rect className={pickClass} fill="none" strokeWidth="1.5" x={x - w} y={Y - h} width={w * 2} height={h * 2} rx="11" />
      )}
      <path className={pickClass} fill="none" strokeWidth="1.5" d={`M${x} ${Y + h}V${HEIGHT}`} />
    </>
  );
}

/**
 * 고른 단계의 정보. 흐름도 바로 아래에 펼친다. title은 단계 이름, label은 이 묶음을 읽는 이름, tags는 종류와 상태의 칩이다.
 * children에는 FlowFacts, FlowHint와 변경 기록(Entries)을 차례로 둔다. 묶음 사이에는 선이 그어진다.
 */
export function FlowDetail({ id, label, title, tags, children }: { id: string; label: string; title: string; tags: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="flex flex-col divide-y divide-line border-t border-text" aria-label={label}>
      <header className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h3 className="text-base font-semibold wrap-anywhere text-text">{title}</h3>
        {tags}
      </header>
      {children}
    </section>
  );
}

/** 단계 정보의 값 줄: 책임자, 이 단계에 온 시각. */
export function FlowFacts({ children }: { children: ReactNode }) {
  return <dl className="flex flex-wrap gap-x-6 gap-y-2 px-4 py-3 text-sm">{children}</dl>;
}

/** 값 하나. at을 주면 시각으로 읽힌다. */
export function FlowFact({ label, at, children }: { label: string; at?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <dt className="flex-none text-text-3">{label}</dt>
      <dd className="min-w-0 text-text">{at === undefined ? children : <time dateTime={at}>{children}</time>}</dd>
    </div>
  );
}

/** 단계 정보에 기록이 없을 때의 안내 한 줄. */
export function FlowHint({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3 text-sm leading-snug text-text-2">{children}</p>;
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
