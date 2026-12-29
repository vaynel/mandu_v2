import { useId, useMemo, useState } from 'react';
import type { Person, Step, TaskCard, TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { en, ko } from '../lib/messages.js';
import { shapeOf } from '../lib/people.js';
import { Who } from '../ui/Avatar.js';
import { Entries, Entry } from '../ui/Changes.js';
import { Flow as FlowChart, FlowDetail, FlowFact, FlowFacts, FlowHint, FlowLine, type FlowStep } from '../ui/Flow.js';
import { Tag, type TagTone } from '../ui/Tag.js';
import { Track as TrackLine } from '../ui/Track.js';
import { type Action, type StepMove, type StepRecord, type StepState, stepRecords, stepStates, trackOf } from './rules.js';

/** 단계 이름. 기본 흐름의 단계는 표시 언어에 맞는 말로, 사람이 고친 단계는 적은 그대로 보여 준다. */
export function useStepName(): (step: Pick<Step, 'key' | 'label'> | null) => string {
  const { t } = useI18n();
  return (step) => {
    if (step === null) return t('step.done');
    const key = `step.${step.key}` as MessageKey;
    return key in en && ko[key] === step.label ? t(key) : step.label;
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
 * 단계를 고르면 그 단계를 누가 맡고 있는지, 누가 언제 넘겼는지를 그림 아래에 펼친다. 같은 단계를 다시 고르면 닫힌다.
 * line은 좁은 화면에서 옆으로 밀지 않는 한 줄의 표식으로 그릴 때다. 돌아가는 길을 그리지 않으므로 고른 단계의 정보에 글로 적는다.
 */
export function Flow({ task, line = false }: { task: TaskDetail; line?: boolean }) {
  const { t } = useI18n();
  const name = useStepName();
  const detailId = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const states = stepStates(task);
  const steps = task.steps;
  const records = useMemo(() => stepRecords(task.steps, task.history), [task.steps, task.history]);
  const current = task.stepPosition === null ? null : (steps[task.stepPosition - 1] ?? null);
  const alt =
    task.status === 'done'
      ? t('flow.alt.done', { count: steps.length })
      : current === null
        ? t('flow.alt.todo', { count: steps.length })
        : t('flow.alt', { count: steps.length, now: name(current) });
  const index = steps.findIndex((step) => step.key === picked);
  const step = steps[index];

  const end = { name: t('step.done'), done: task.status === 'done' };
  const selected = step === undefined ? null : step.key;
  const onSelect = (key: string) => setPicked((now) => (now === key ? null : key));
  const items: FlowStep[] = steps.map((item, at) => ({
    key: item.key,
    name: name(item),
    shape: item.shape,
    state: states[at] ?? 'next',
    backTo: item.backTo,
    backLabel: t(item.key === 'approve' ? 'flow.back.approve' : 'flow.back.review'),
    text: `${name(item)}${item.shape === 'gate' ? ` (${t('step.gate')})` : ''}: ${t(`step.state.${states[at] ?? 'next'}` as MessageKey)}`,
  }));
  const detail =
    step === undefined ? null : (
      <StepDetail id={detailId} step={step} state={states[index] ?? 'next'} record={records[index]!} owner={task.owner} backTo={step.backTo !== null ? (steps[step.backTo - 1] ?? null) : null} />
    );

  if (line) {
    return (
      <FlowLine label={t('flow.title')} alt={alt} end={end} selected={selected} onSelect={onSelect} detailId={detailId} steps={items}>
        {detail}
      </FlowLine>
    );
  }
  return (
    <FlowChart
      label={t('flow.title')}
      alt={alt}
      // 좁은 화면에서는 그림이 옆으로 넘친다. 지금 단계가 가운데 오도록 옮겨 두어, 열자마자 어디까지 왔는지 보이게 한다.
      focus={task.status === 'done' ? steps.length : Math.max(0, (task.stepPosition ?? 1) - 1)}
      end={end}
      selected={selected}
      onSelect={onSelect}
      detailId={detailId}
      steps={items}
    >
      {detail}
    </FlowChart>
  );
}

const STATE_TONE: Record<StepState, TagTone> = { done: 'ok', now: 'neutral', next: 'line' };

/**
 * 고른 단계의 정보: 종류와 상태, 지금 단계의 책임자, 이 단계를 넘기거나 돌려보낸 기록(최근 것부터).
 * 판단을 되돌릴 때의 목적지는 그림을 보지 않고도 확인할 수 있게 글로 적는다.
 */
function StepDetail({ id, step, state, record, owner, backTo }: { id: string; step: Step; state: StepState; record: StepRecord; owner: Person | null; backTo: Step | null }) {
  const { t, dateTime } = useI18n();
  const name = useStepName();
  const gate = step.shape === 'gate';
  const backLabel = t(step.key === 'approve' ? 'flow.back.approve' : 'flow.back.review');
  const tag = (move: StepMove) => {
    if (move.kind === 'pass') return <Tag tone="ok">{t('flow.move.pass')}</Tag>;
    if (move.kind === 'back') return <Tag tone="line">{backLabel}</Tag>;
    return <Tag tone={move.kind === 'reset' ? 'line' : 'neutral'}>{t(move.kind === 'reset' ? 'flow.move.reset' : 'flow.move.next')}</Tag>;
  };
  const where = (move: StepMove) => {
    // AI 팀원이 넘겼으면 어느 서버에서 했는지를 함께 적는다.
    const device = move.device === null ? null : t('history.onDevice', { name: move.device });
    const to = move.kind === 'reset' ? null : move.to === null ? t('flow.move.to.done') : t(move.kind === 'back' ? 'flow.move.to.back' : 'flow.move.to.next', { step: name(move.to) });
    const parts = [device, to].filter((part) => part !== null);
    return parts.length === 0 ? null : parts.join(', ');
  };

  return (
    <FlowDetail
      id={id}
      label={t('flow.detail.label', { step: name(step) })}
      title={name(step)}
      tags={
        <>
          <Tag>{t(gate ? 'flow.kind.gate' : 'flow.kind.step')}</Tag>
          {/* 판단 단계가 지금이면 사람이 볼 차례다. */}
          <Tag tone={state === 'now' && gate ? 'turn' : STATE_TONE[state]}>{t(`step.state.${state}` as MessageKey)}</Tag>
        </>
      }
    >
      {state === 'now' ? (
        <FlowFacts>
          <FlowFact label={t('task.field.owner')}>
            <Who name={owner?.displayName ?? null} kind={shapeOf(owner?.kind)} none={t('task.owner.none')} />
          </FlowFact>
          {record.arrivedAt === null ? null : (
            <FlowFact label={t('flow.detail.arrived')} at={record.arrivedAt}>
              {dateTime(record.arrivedAt)}
            </FlowFact>
          )}
        </FlowFacts>
      ) : null}
      {backTo === null ? null : <FlowHint>{t('flow.back.hint', { label: backLabel, step: name(backTo) })}</FlowHint>}
      {record.moves.length > 0 ? null : state === 'now' ? null : <FlowHint>{t(state === 'done' ? 'flow.detail.norecord' : 'flow.detail.next')}</FlowHint>}
      {record.moves.length === 0 ? null : (
        <Entries ordered>
          {record.moves.map((move) => (
            <Entry key={`${move.version}:${move.at}`} tag={tag(move)} who={move.by ?? t('history.system')} kind={shapeOf(move.byKind)} extra={where(move)} at={move.at} time={dateTime(move.at)}>
              {null}
            </Entry>
          ))}
        </Entries>
      )}
    </FlowDetail>
  );
}
