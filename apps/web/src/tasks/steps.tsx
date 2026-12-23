import { useEffect, useRef } from 'react';
import type { Step, TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { en } from '../lib/messages.js';
import { type Action, stepStates, trackOf } from './rules.js';

/** 단계 이름. 기본 흐름의 단계는 표시 언어에 맞는 말로, 사람이 고친 단계는 적은 그대로 보여 준다. */
export function useStepName(): (step: Step | null) => string {
  const { t } = useI18n();
  return (step) => {
    if (step === null) return t('step.done');
    const key = `step.${step.key}` as MessageKey;
    return key in en ? t(key) : step.label;
  };
}

/** 동작의 이름과, 끝난 뒤 알릴 말. */
export function useActionText(): { label(action: Action): string; done(action: Action, title: string): string } {
  const { t } = useI18n();
  const name = useStepName();
  return {
    label(action) {
      if (action.kind === 'start') return t('act.start');
      if (action.kind === 'unstart') return t('act.unstart');
      if (action.kind === 'back') return t('act.back', { step: name(action.target) });
      if (action.target === null) return t(action.pass ? 'act.pass.finish' : 'act.finish');
      return t(action.pass ? 'act.pass' : 'act.next', { step: name(action.target) });
    },
    done(action, title) {
      if (action.kind === 'start') return t('act.done.start', { title });
      if (action.kind === 'unstart') return t('act.done.unstart', { title });
      if (action.kind === 'back') return t('act.done.back', { title, step: name(action.target) });
      return action.target === null ? t('act.done.finish', { title }) : t('act.done.step', { title, step: name(action.target) });
    },
  };
}

/** 카드의 단계 줄: 흐름도에서 이전, 현재, 다음 세 단계를 잘라 보여 준다. 마름모는 판단 단계다. */
export function Track({ task }: { task: TaskCard }) {
  const { t } = useI18n();
  const name = useStepName();
  if (task.steps.length === 0) return null;
  return (
    <ol className="track" aria-label={t('step.label')}>
      {trackOf(task).map(({ step, state }) => (
        <li key={step.key} className={`is-${state === 'now' ? 'now' : state === 'done' ? 'done' : 'next'}${step.shape === 'gate' ? ' is-gate' : ''}`}>
          <span className="sr">{t(`step.state.${state}` as MessageKey)}: </span>
          {name(step)}
          {step.shape === 'gate' ? <span className="sr"> ({t('step.gate')})</span> : null}
        </li>
      ))}
    </ol>
  );
}

const DX = 132;
const X0 = 64;
const Y = 92;
const SIZE = { step: [46, 18], gate: [52, 26], end: [30, 16] } as const;

/**
 * 업무 흐름도. 사각형은 작업, 마름모는 판단(리뷰, 승인), 점선은 리뷰에서 수정 요청이나 반려가 나왔을 때 돌아가는 단계다.
 * 그림과 같은 내용을 글로도 읽을 수 있게 단계 목록을 함께 둔다.
 */
export function Flow({ task }: { task: TaskCard }) {
  const { t } = useI18n();
  const name = useStepName();
  const states = stepStates(task);
  const steps = task.steps;
  const x = (index: number) => X0 + index * DX;
  const width = X0 * 2 + steps.length * DX;
  const current = task.stepPosition === null ? null : (steps[task.stepPosition - 1] ?? null);
  const alt =
    task.status === 'done'
      ? t('flow.alt.done', { count: steps.length })
      : current === null
        ? t('flow.alt.todo', { count: steps.length })
        : t('flow.alt', { count: steps.length, now: name(current) });

 
  // 좁은 화면에서는 그림이 옆으로 넘친다. 지금 단계가 가운데 오도록 옮겨 두어, 열자마자 어디까지 왔는지 보이게 한다.
  const scroller = useRef<HTMLDivElement>(null);
  const focus = task.status === 'done' ? steps.length : Math.max(0, (task.stepPosition ?? 1) - 1);
  useEffect(() => {
    const box = scroller.current;
    if (box === null || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = (x(focus) / width) * box.scrollWidth - box.clientWidth / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 단계가 바뀔 때만 다시 맞춘다
  }, [focus, width]);

  return (
    <div className="flow__scroll" ref={scroller} tabIndex={0} role="group" aria-label={t('flow.title')}>
      <svg className="flow__svg flow__svg--task" viewBox={`0 0 ${width} 150`} style={{ minWidth: Math.min(width, 920) }} role="img" aria-label={alt}>
        <defs>
          <marker id="ah-done" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8Z" fill="#3f3f46" />
          </marker>
          <marker id="ah-next" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8Z" fill="#a0a0aa" />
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
              <path className="fc-loop" d={`M${from} ${Y - SIZE.gate[1]}V${top + r}Q${from} ${top} ${from - r} ${top}H${to + r}Q${to} ${top} ${to} ${top + r}V${Y - SIZE.step[1] - 4}`} markerEnd="url(#ah-next)" />
              <text className="fc-elabel" x={(from + to) / 2} y={top - 6}>
                {t(step.key === 'approve' ? 'flow.back.approve' : 'flow.back.review')}
              </text>
            </g>
          );
        })}
        {/* 앞으로 가는 길 */}
        {[...steps, null].map((step, index) => {
          if (index === 0) return null;
          const before = steps[index - 1]!;
          const done = states[index - 1] === 'done';
          const x1 = x(index - 1) + SIZE[before.shape][0];
          const x2 = x(index) - (step === null ? SIZE.end[0] : SIZE[step.shape][0]) - 3;
          return <path key={`edge-${index}`} className={`fc-edge fc-edge--${done ? 'done' : 'next'}`} d={`M${x1} ${Y}H${x2}`} markerEnd={`url(#ah-${done ? 'done' : 'next'})`} />;
        })}
        {steps.map((step, index) => {
          const [w, h] = SIZE[step.shape];
          const state = states[index] === 'now' ? 'run' : states[index];
          return (
            <g key={step.key} className={`fc-node fc-node--${state}`}>
              {step.shape === 'gate' ? (
                <path className="fc-shape" d={`M${x(index) - w} ${Y}L${x(index)} ${Y - h}L${x(index) + w} ${Y}L${x(index)} ${Y + h}Z`} />
              ) : (
                <rect className="fc-shape" x={x(index) - w} y={Y - h} width={w * 2} height={h * 2} rx="8" />
              )}
              <text className="fc-text" x={x(index)} y={Y + 4}>
                {name(step)}
              </text>
            </g>
          );
        })}
        <g className={`fc-node fc-node--${task.status === 'done' ? 'done' : 'next'}`}>
          <rect className="fc-shape" x={x(steps.length) - SIZE.end[0]} y={Y - SIZE.end[1]} width={SIZE.end[0] * 2} height={SIZE.end[1] * 2} rx={SIZE.end[1]} />
          <text className="fc-text" x={x(steps.length)} y={Y + 4}>
            {t('step.done')}
          </text>
        </g>
      </svg>
      <ol className="sr">
        {steps.map((step, index) => (
          <li key={step.key}>
            {name(step)}
            {step.shape === 'gate' ? ` (${t('step.gate')})` : ''}: {t(`step.state.${states[index] ?? 'next'}` as MessageKey)}
          </li>
        ))}
      </ol>
    </div>
  );
}
