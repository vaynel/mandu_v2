import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useLoad } from '../components.js';
import { api, type LinkedTask, type TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';

/**
 * 선행·후속 업무. 선행 업무가 모두 끝나야 이 업무를 시작할 수 있다.
 * 왼쪽에서 오른쪽으로 먼저 끝나야 하는 업무, 이 업무, 이 업무를 기다리는 업무를 놓는다.
 */
export function Links({
  task,
  editable,
  busy,
  onLink,
  onUnlink,
}: {
  task: TaskDetail;
  editable: boolean;
  busy: boolean;
  onLink(predecessorId: string): void;
  onUnlink(predecessor: LinkedTask): void;
}) {
  const { t } = useI18n();
  const selectId = useId();
  const [picked, setPicked] = useState('');
  // 시작 전인 업무에만 선행 업무를 새로 건다.
  const canAdd = editable && task.status === 'todo';
  const { result } = useLoad(async () => (canAdd ? api.tasks(task.projectId) : []), `${task.id}:${task.version}:${canAdd}`);
  const linked = new Set([task.id, ...task.predecessors.map((item) => item.id), ...task.successors.map((item) => item.id)]);
  const candidates = result.state === 'ready' ? result.data.filter((item) => !linked.has(item.id)) : [];
  const href = (id: string) => `/projects/${task.projectId}/tasks/${id}`;
  const waiting = task.predecessors.filter((item) => item.status !== 'done');

  const column = (items: LinkedTask[], empty: MessageKey, removable: boolean) =>
    items.length === 0 ? (
      <p className="links__empty">{t(empty)}</p>
    ) : (
      <ul className="links__list">
        {items.map((item) => (
          <li key={item.id} className={`links__item${item.status === 'done' ? ' is-done' : ''}`}>
            <a href={href(item.id)} onClick={onLinkClick}>
              <strong>{item.title}</strong>
              <small>{t(`status.${item.status}` as MessageKey)}</small>
            </a>
            {removable ? (
              <button className="btn btn--quiet" type="button" disabled={busy} aria-label={t('task.links.removeOf', { title: item.title })} onClick={() => onUnlink(item)}>
                {t('task.links.remove')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    );

  return (
    <section className="panel panel--next" aria-labelledby="task-links-title">
      <header className="panel__head">
        <h3 id="task-links-title">{t('task.links.title')}</h3>
        {waiting.length === 0 ? null : <span className="panel__note">{t('task.links.waiting', { count: waiting.length })}</span>}
      </header>
      {/* 취소된 선행 업무는 저절로 풀리지 않는다. 책임자가 연결을 지우거나 그 업무를 다시 열어야 한다. */}
      {task.status === 'todo' && waiting.some((item) => item.status === 'canceled') ? (
        <p className="infonote" role="note">
          {t('task.links.canceled')}
        </p>
      ) : null}
      <div className="panel__body links">
        <div className="links__col">
          <h4>{t('task.links.before')}</h4>
          {column(task.predecessors, 'task.links.before.empty', editable && task.status !== 'done' && task.status !== 'canceled')}
        </div>
        <ArrowRight className="ic links__arrow" aria-hidden="true" />
        <div className="links__col links__col--self">
          <h4>{t('task.links.self')}</h4>
          <p className="links__item links__item--self">
            <strong>{task.title}</strong>
            <small>{t(`status.${task.status}` as MessageKey)}</small>
          </p>
        </div>
        <ArrowRight className="ic links__arrow" aria-hidden="true" />
        <div className="links__col">
          <h4>{t('task.links.after')}</h4>
          {column(task.successors, 'task.links.after.empty', false)}
        </div>
      </div>
      {canAdd ? (
        <form
          className="panel__body panel__body--add links__add"
          onSubmit={(event) => {
            event.preventDefault();
            if (picked === '') return;
            onLink(picked);
            setPicked('');
          }}
        >
          <label className="sr" htmlFor={selectId}>
            {t('task.links.add.label')}
          </label>
          <select id={selectId} className="inp" value={picked} disabled={busy} onChange={(event) => setPicked(event.target.value)}>
            <option value="">{t('task.links.add.placeholder')}</option>
            {candidates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
          <button className="btn" type="submit" disabled={busy || picked === ''}>
            {t('task.links.add')}
          </button>
        </form>
      ) : null}
    </section>
  );
}
