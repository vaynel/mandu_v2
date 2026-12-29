import { useState } from 'react';
import type { ChangeRequest, Step, TaskDetail, TaskRevision } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { shapeOf, usePersonName } from '../lib/people.js';
import { Button } from '../ui/Button.js';
import { Change, ChangeList, Entries, Entry, Remark } from '../ui/Changes.js';
import { Textarea } from '../ui/Input.js';
import { EmptyNote, Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Tag } from '../ui/Tag.js';
import { FIELD } from './fields.js';
import { useStepName } from './steps.js';

type FlowProposal = { version: number; steps: Step[] };

/** 값 하나를 사람이 읽는 말로 바꾼다. 비어 있으면 '없음'. */
function useValueText(): (field: string, value: unknown) => string {
  const { t, date } = useI18n();
  const stepName = useStepName();
  return (field, value) => {
    if (value === null || value === undefined || value === '') return t('history.none');
    if (field === 'priority') return t(`priority.${String(value)}` as MessageKey);
    if (field === 'status') return t(`status.${String(value)}` as MessageKey);
    if (field === 'start' || field === 'due') return date(String(value));
    if (field === 'flow') {
      const steps = (Array.isArray(value) ? value : (value as FlowProposal).steps) as Step[];
      return steps.map((step, i) => {
        const destination = step.backTo === null ? null : steps[step.backTo - 1];
        const suffix = destination ? ' (' + t('flow.destination', { step: stepName(destination) }) + ')' : '';
        return `${i + 1}. ${stepName(step)}${suffix}`;
      }).join('\n');
    }
    if (field === 'step') return stepName(value as Step);
    if (typeof value === 'boolean') return t(value ? 'history.yes' : 'history.no');
    return String(value);
  };
}

/** 이전 값이 없는 기록: 등록과, 결정 요청에 관한 것. 무엇에서 바뀌었는지를 적지 않는다. */
const isEvent = (field: string) => field === 'created' || field === 'pullRequested' || field === 'pullDismissed' || field === 'agentDecision' || field.startsWith('decision');

/** 수정 이력. 최근 것부터, 버전마다 누가 무엇을 어떻게 바꿨는지 보여 준다. */
export function History({ history }: { history: TaskRevision[] }) {
  const { t, date } = useI18n();
  const personName = usePersonName();
  const text = useValueText();
  // 이름 옆의 덧붙임: AI 팀원이 어느 서버에서 했는지, 누구의 요청을 승인한 것인지. 서버 이름은 사람이 정한 글이라 글로만 보인다.
  const extra = (item: TaskRevision) => {
    const parts = [
      item.device === null || item.device === undefined ? null : t('history.onDevice', { name: item.device }),
      item.requestedBy === null ? null : t('history.requestedBy', { name: personName(item.requestedBy, item.requestedByKind) }),
    ].filter((part) => part !== null);
    return parts.length === 0 ? null : parts.join(', ');
  };
  return (
    <Panel id="task-history-title" title={t('history.title')} note={t('history.count', { count: history.length })} flush>
      {history.length === 0 ? (
        <EmptyNote>{t('history.empty')}</EmptyNote>
      ) : (
        <Entries ordered>
          {history.map((item, index) => (
            <Entry
              key={`${item.version}:${index}`}
              tag={<Tag>{t('history.version', { version: item.version })}</Tag>}
              who={item.by ?? t('history.system')}
              kind={shapeOf(item.byKind)}
              extra={extra(item)}
              at={item.at}
              time={date(item.at)}
            >
              <ChangeList>
                {Object.entries(item.changes).map(([field, change]) => (
                  <Change
                    key={field}
                    label={t(FIELD[field] ?? 'history.field.other')}
                    from={isEvent(field) ? undefined : text(field, change.from)}
                    // 결정한 기록은 질문과 답을 두 줄로 적는다.
                    to={field === 'decisionAnswered' ? `${text(field, change.from)}\n${text(field, change.to)}` : text(field, change.to)}
                    toLabel={t('history.to')}
                    long={field === 'flow'}
                    fold={field === 'goal' || field === 'criteria' || field === 'result' ? t('history.textChanged') : undefined}
                  />
                ))}
              </ChangeList>
            </Entry>
          ))}
        </Entries>
      )}
    </Panel>
  );
}

/** 수정 요청. 고칠 수 없는 팀원이 올린 변경을 고칠 수 있는 사람이 승인하거나 반려한다. */
export function ChangeRequests({
  task,
  busy,
  onDecide,
  onCancel,
}: {
  task: TaskDetail;
  busy: boolean;
  onDecide(request: ChangeRequest, approve: boolean, note: string): void;
  onCancel(request: ChangeRequest): void;
}) {
  const { t, date } = useI18n();
  const personName = usePersonName();
  const text = useValueText();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const open = task.changeRequests.filter((item) => item.state === 'open').length;
  /** 지금 업무의 값. 제안과 나란히 보여 준다. */
  const current = (field: string): unknown => {
    if (field === 'flow') return task.steps;
    if (field === 'ownerId') return task.owner === null ? null : personName(task.owner.displayName, task.owner.kind);
    return (task as unknown as Record<string, unknown>)[field];
  };

  const stale = (request: ChangeRequest) => request.changes.flow !== undefined && (request.changes.flow as FlowProposal).version !== task.version;
  return (
    <Panel id="task-requests-title" title={t('requests.title')} note={open === 0 ? null : t('requests.open', { count: open })} flush>
      {task.changeRequests.length === 0 ? (
        <EmptyNote>{t('requests.empty')}</EmptyNote>
      ) : (
        <Entries>
          {task.changeRequests.map((request) => (
            <Entry
              key={request.id}
              tag={<Tag tone={request.state === 'open' ? 'turn' : request.state === 'approved' ? 'ok' : 'line'}>{t(`requests.state.${request.state}` as MessageKey)}</Tag>}
              who={request.requestedBy?.displayName ?? t('history.system')}
              kind={shapeOf(request.requestedBy?.kind)}
              at={request.createdAt}
              time={date(request.createdAt)}
            >
              {request.note === '' ? null : <Remark>{request.note}</Remark>}
              <ChangeList>
                {Object.entries(request.changes).map(([field, value]) => (
                  <Change
                    key={field}
                    label={t(FIELD[field] ?? 'history.field.other')}
                    from={request.state === 'open' ? text(field, current(field)) : undefined}
                    to={text(field, field === 'ownerId' ? (value === null ? null : request.ownerName === null ? value : personName(request.ownerName, request.ownerKind)) : value)}
                    toLabel={t('history.to')}
                    long={field === 'goal' || field === 'criteria' || field === 'flow'}
                  />
                ))}
              </ChangeList>
              {request.state === 'open' || request.decidedBy === null ? null : (
                <Remark by={t(request.state === 'approved' ? 'requests.approvedBy' : 'requests.rejectedBy', { name: request.decidedBy })} kind={shapeOf(request.decidedByKind)}>
                  {request.decisionNote}
                </Remark>
              )}
              {request.state === 'open' && request.changes.flow !== undefined && (
                <Note tone={stale(request) ? 'stop' : 'info'} standing>{t(stale(request) ? 'reason.task.flow_stale' : 'flow.impact')}</Note>
              )}
              {request.canDecide ? (
                <div className="mt-1 flex flex-col gap-2">
                  {/* 여러 줄로 쓰고 쓴 내용을 다시 볼 수 있게 넓은 입력란을 둔다. */}
                  <Textarea
                    value={notes[request.id] ?? ''}
                    maxLength={2000}
                    placeholder={t('requests.note.placeholder')}
                    aria-label={t('requests.note.label', { name: request.requestedBy === null ? '' : personName(request.requestedBy.displayName, request.requestedBy.kind) })}
                    onChange={(event) => setNotes((all) => ({ ...all, [request.id]: event.target.value }))}
                  />
                  <div className="flex flex-wrap justify-end gap-2">
                    {/* 반려할 수 있는지는 서버가 따로 알려 준다. AI 팀원은 승인만 할 수 있다. */}
                    {request.canReject ? (
                      <Button disabled={busy} onClick={() => onDecide(request, false, notes[request.id] ?? '')}>
                        {t('requests.reject')}
                      </Button>
                    ) : null}
                    <Button variant="turn" disabled={busy || stale(request)} onClick={() => onDecide(request, true, notes[request.id] ?? '')}>
                      {t('requests.approve')}
                    </Button>
                  </div>
                </div>
              ) : null}
              {request.canCancel ? (
                <div className="flex justify-end">
                  <Button variant="quiet" disabled={busy} onClick={() => onCancel(request)}>
                    {t('requests.cancel')}
                  </Button>
                </div>
              ) : null}
            </Entry>
          ))}
        </Entries>
      )}
    </Panel>
  );
}
