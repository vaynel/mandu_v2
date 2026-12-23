import type { Step, TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { en } from '../lib/messages.js';
import { Flow as FlowChart } from '../ui/Flow.js';
import { Track as TrackLine } from '../ui/Track.js';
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
    <TrackLine
      label={t('step.label')}
      steps={trackOf(task).map(({ step, state }) => ({
        key: step.key,
        name: name(step),
        state,
        gate: step.shape === 'gate',
        before: `${t(`step.state.${state}` as MessageKey)}: `,
        after: step.shape === 'gate' ? ` (${t('step.gate')})` : undefined,
      }))}
    />
  );
}

/**
 * 업무 흐름도. 사각형은 작업, 마름모는 판단(리뷰, 승인), 점선은 리뷰에서 수정 요청이나 반려가 나왔을 때 돌아가는 단계다.
 * 그림과 같은 내용을 글로도 읽을 수 있게 단계 목록을 함께 둔다.
 */
export function Flow({ task }: { task: TaskCard }) {
  const { t } = useI18n();
  const name = useStepName();
  const states = stepStates(task);
  const steps = task.steps;
  const current = task.stepPosition === null ? null : (steps[task.stepPosition - 1] ?? null);
  const alt =
    task.status === 'done'
      ? t('flow.alt.done', { count: steps.length })
      : current === null
        ? t('flow.alt.todo', { count: steps.length })
        : t('flow.alt', { count: steps.length, now: name(current) });

  return (
    <FlowChart
      label={t('flow.title')}
      alt={alt}
      // 좁은 화면에서는 그림이 옆으로 넘친다. 지금 단계가 가운데 오도록 옮겨 두어, 열자마자 어디까지 왔는지 보이게 한다.
      focus={task.status === 'done' ? steps.length : Math.max(0, (task.stepPosition ?? 1) - 1)}
      end={{ name: t('step.done'), done: task.status === 'done' }}
      steps={steps.map((step, index) => ({
        key: step.key,
        name: name(step),
        shape: step.shape,
        state: states[index] ?? 'next',
        backTo: step.backTo,
        backLabel: t(step.key === 'approve' ? 'flow.back.approve' : 'flow.back.review'),
        text: `${name(step)}${step.shape === 'gate' ? ` (${t('step.gate')})` : ''}: ${t(`step.state.${states[index] ?? 'next'}` as MessageKey)}`,
      }))}
    />
  );
}
