import { useState } from 'react';
import type { ChangeRequest, Step, TaskDetail, TaskRevision } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { useStepName } from './steps.js';

/** 이력과 요청에 나오는 항목의 이름. */
const FIELD: Record<string, MessageKey> = {
  title: 'task.field.title',
  goal: 'task.field.goal',
  criteria: 'task.field.criteria',
  owner: 'task.field.owner',
  ownerId: 'task.field.owner',
  priority: 'task.field.priority',
  start: 'task.field.start',
  due: 'task.field.due',
  reviewRequired: 'task.field.review',
  docsRequired: 'task.field.docs',
  status: 'history.field.status',
  step: 'history.field.step',
  hold: 'history.field.hold',
  predecessor: 'history.field.predecessor',
  file: 'history.field.file',
  result: 'history.field.result',
  created: 'history.field.created',
};

/** 값 하나를 사람이 읽는 말로 바꾼다. 비어 있으면 '없음'. */
function useValueText(): (field: string, value: unknown) => string {
  const { t, date } = useI18n();
  const stepName = useStepName();
  return (field, value) => {
    if (value === null || value === undefined || value === '') return t('history.none');
    if (field === 'priority') return t(`priority.${String(value)}` as MessageKey);
    if (field === 'status') return t(`status.${String(value)}` as MessageKey);
    if (field === 'start' || field === 'due') return date(String(value));
    if (field === 'step') return stepName(value as Step);
    if (typeof value === 'boolean') return t(value ? 'history.yes' : 'history.no');
    return String(value);
  };
}

/** 수정 이력. 최근 것부터, 버전마다 누가 무엇을 어떻게 바꿨는지 보여 준다. */
export function History({ history }: { history: TaskRevision[] }) {
  const { t, date } = useI18n();
  const text = useValueText();
  return (
    <section className="panel" aria-labelledby="task-history-title">
      <header className="panel__head">
        <h3 id="task-history-title">{t('history.title')}</h3>
        <span className="panel__note">{t('history.count', { count: history.length })}</span>
      </header>
      {history.length === 0 ? (
        <div className="panel__body emptynote">
          <p>{t('history.empty')}</p>
        </div>
      ) : (
        <ol className="history">
          {history.map((item, index) => (
            <li key={`${item.version}:${index}`}>
              <p className="history__head">
                <span className="tag">{t('history.version', { version: item.version })}</span>
                <strong>{item.by ?? t('history.system')}</strong>
                {item.requestedBy === null ? null : <span>{t('history.requestedBy', { name: item.requestedBy })}</span>}
                <time dateTime={item.at}>{date(item.at)}</time>
              </p>
              <ul className="history__changes">
                {Object.entries(item.changes).map(([field, change]) => (
                  <li key={field}>
                    <span className="history__field">{t(FIELD[field] ?? 'history.field.other')}</span>
                    {field === 'created' ? (
                      <span>{text(field, change.to)}</span>
                    ) : field === 'goal' || field === 'criteria' || field === 'result' ? (
                      <details>
                        <summary>{t('history.textChanged')}</summary>
                        <p className="history__text">
                          <del>{text(field, change.from)}</del>
                        </p>
                        <p className="history__text">
                          <ins>{text(field, change.to)}</ins>
                        </p>
                      </details>
                    ) : (
                      <span>
                        <del>{text(field, change.from)}</del>
                        <span aria-hidden="true"> → </span>
                        <span className="sr">{t('history.to')}</span>
                        <ins>{text(field, change.to)}</ins>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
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
  const text = useValueText();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const open = task.changeRequests.filter((item) => item.state === 'open').length;
  /** 지금 업무의 값. 제안과 나란히 보여 준다. */
  const current = (field: string): unknown => {
    if (field === 'ownerId') return task.owner?.displayName ?? null;
    return (task as unknown as Record<string, unknown>)[field];
  };

  return (
    <section className="panel" aria-labelledby="task-requests-title">
      <header className="panel__head">
        <h3 id="task-requests-title">{t('requests.title')}</h3>
        {open === 0 ? null : <span className="panel__note">{t('requests.open', { count: open })}</span>}
      </header>
      {task.changeRequests.length === 0 ? (
        <div className="panel__body emptynote">
          <p>{t('requests.empty')}</p>
        </div>
      ) : null}
      <ul className="requests">
        {task.changeRequests.map((request) => (
          <li key={request.id} className={request.state === 'open' ? 'is-open' : undefined}>
            <p className="history__head">
              <span className={`tag ${request.state === 'open' ? 'tag--turn' : request.state === 'approved' ? 'tag--ok' : 'tag--line'}`}>
                {t(`requests.state.${request.state}` as MessageKey)}
              </span>
              <strong>{request.requestedBy?.displayName ?? t('history.system')}</strong>
              <time dateTime={request.createdAt}>{date(request.createdAt)}</time>
            </p>
            {request.note === '' ? null : <p className="requests__note">{request.note}</p>}
            <ul className="history__changes">
              {Object.entries(request.changes).map(([field, value]) => (
                <li key={field} className={field === 'goal' || field === 'criteria' ? 'is-long' : undefined}>
                  <span className="history__field">{t(FIELD[field] ?? 'history.field.other')}</span>
                  <span>
                    {request.state === 'open' ? (
                      <>
                        <del>{text(field, current(field))}</del>
                        <span aria-hidden="true"> → </span>
                        <span className="sr">{t('history.to')}</span>
                      </>
                    ) : null}
                    <ins>{text(field, field === 'ownerId' ? (value === null ? null : (request.ownerName ?? value)) : value)}</ins>
                  </span>
                </li>
              ))}
            </ul>
            {request.state === 'open' || request.decidedBy === null ? null : (
              <div className="requests__decision">
                <p>{t(request.state === 'approved' ? 'requests.approvedBy' : 'requests.rejectedBy', { name: request.decidedBy })}</p>
                {request.decisionNote === null ? null : <p className="requests__note">{request.decisionNote}</p>}
              </div>
            )}
            {request.canDecide ? (
              <div className="requests__actions">
                {/* 여러 줄로 쓰고 쓴 내용을 다시 볼 수 있게 넓은 입력란을 둔다. */}
                <textarea
                  className="inp requests__input"
                  rows={3}
                  value={notes[request.id] ?? ''}
                  maxLength={2000}
                  placeholder={t('requests.note.placeholder')}
                  aria-label={t('requests.note.label', { name: request.requestedBy?.displayName ?? '' })}
                  onChange={(event) => setNotes((all) => ({ ...all, [request.id]: event.target.value }))}
                />
                <button className="btn" type="button" disabled={busy} onClick={() => onDecide(request, false, notes[request.id] ?? '')}>
                  {t('requests.reject')}
                </button>
                <button className="btn btn--primary" type="button" disabled={busy} onClick={() => onDecide(request, true, notes[request.id] ?? '')}>
                  {t('requests.approve')}
                </button>
              </div>
            ) : null}
            {request.canCancel ? (
              <div className="requests__actions">
                <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => onCancel(request)}>
                  {t('requests.cancel')}
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
