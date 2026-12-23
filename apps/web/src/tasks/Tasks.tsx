import { Columns3, Ellipsis, List, Plus, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { initial, LoadState, useLoad, useToast } from '../components.js';
import { api, type ProjectDetail, type TaskCard, type TaskStatus } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';
import { COLUMNS, daysLate, moves, todayIn } from './rules.js';

type Movable = Exclude<TaskStatus, 'canceled'>;

// 시안의 상태 점 색 이름. 진행 중만 이름이 다르다.
const DOT: Record<Movable, string> = { todo: 'todo', active: 'doing', review: 'review', done: 'done' };

/** 지금 상태에서 그 상태로 옮기는 동작의 이름. */
export function moveLabel(from: TaskStatus, to: Movable): MessageKey {
  if (to === 'active') return from === 'review' ? 'task.move.back' : 'task.move.start';
  if (to === 'todo') return 'task.move.todo';
  return to === 'review' ? 'task.move.review' : 'task.move.done';
}

/** 프로젝트의 업무. 칸반과 목록은 같은 자료를 다르게 보여 준다. */
export function Tasks({ project, view }: { project: ProjectDetail; view: 'board' | 'list' }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { result, reload } = useLoad(() => api.tasks(project.id), project.id);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const canWrite = project.state === 'active' && project.role !== 'viewer';
  const today = useMemo(() => todayIn(project.timeZone), [project.timeZone]);

  if (result.state !== 'ready') return <LoadState result={result} retry={() => void reload()} />;
  // 칸반과 목록의 줄은 상위 업무다. 하위 업무는 카드의 진행 수와 목록의 들여쓴 줄, 상위 업무의 상세에서 본다.
  const tasks = result.data.filter((task) => task.parentId === null);
  const children = (parent: TaskCard) => result.data.filter((task) => task.parentId === parent.id);

  async function move(task: TaskCard, status: Movable) {
    setBusy(true);
    try {
      await api.updateTask(task, { status });
      toast(t('task.moved', { title: task.title, status: t(`status.${status}` as MessageKey) }));
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
    // 실패했을 때도 최신 상태로 맞춘다. 실패한 이동은 원래 자리로 돌아간다.
    await reload();
  }

  const href = (target: 'board' | 'list') => `/projects/${project.id}${target === 'list' ? '/list' : ''}`;
  const taskHref = (task: TaskCard) => `/projects/${project.id}/tasks/${task.id}`;

  return (
    <>
      <div className="pagehead">
        <h1>{t('nav.tasks')}</h1>
        <nav className="seg" aria-label={t('tasks.view.label')}>
          <a href={href('list')} onClick={onLinkClick} aria-current={view === 'list' ? 'page' : undefined}>
            <List className="ic" aria-hidden="true" />
            {t('tasks.view.list')}
          </a>
          <a href={href('board')} onClick={onLinkClick} aria-current={view === 'board' ? 'page' : undefined}>
            <Columns3 className="ic" aria-hidden="true" />
            {t('tasks.view.board')}
          </a>
        </nav>
        {canWrite && !adding ? (
          <div className="pagehead__actions">
            <button className="btn btn--primary" type="button" onClick={() => setAdding(true)}>
              <Plus className="ic" aria-hidden="true" />
              {t('tasks.add')}
            </button>
          </div>
        ) : null}
      </div>

      {adding ? <QuickAdd projectId={project.id} onAdded={() => void reload()} onClose={() => setAdding(false)} /> : null}

      {tasks.length === 0 ? (
        <section className="panel">
          <div className="panel__body emptynote">
            <p>{t(canWrite ? 'tasks.empty' : 'tasks.empty.readonly')}</p>
          </div>
        </section>
      ) : view === 'board' ? (
        <div className="board">
          {COLUMNS.map((column) => {
            const items = tasks.filter((task) => task.status === column);
            return (
              <section className="col" key={column} aria-labelledby={`col-${column}`}>
                <header className="col__head">
                  <i className={`stdot stdot--${DOT[column]}`} aria-hidden="true" />
                  <h2 id={`col-${column}`}>{t(`status.${column}` as MessageKey)}</h2>
                  <span className="count">{items.length}</span>
                </header>
                <div className="col__cards">
                  {items.length === 0 ? (
                    <p className="col__empty">{t('tasks.col.empty')}</p>
                  ) : (
                    items.map((task) => (
                      <Card key={task.id} task={task} href={taskHref(task)} today={today} busy={busy} onMove={(status) => void move(task, status)} />
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="panel tablewrap">
          <table className="table tasklist">
            <thead>
              <tr>
                <th scope="col">{t('list.col.task')}</th>
                <th scope="col">{t('list.col.owner')}</th>
                <th scope="col">{t('list.col.priority')}</th>
                <th scope="col">{t('list.col.due')}</th>
              </tr>
            </thead>
            <tbody>
              {COLUMNS.flatMap((column) => {
                const items = tasks.filter((task) => task.status === column);
                if (items.length === 0) return [];
                return [
                  <tr className="group" key={column}>
                    <td colSpan={4}>
                      <i className={`stdot stdot--${DOT[column]}`} aria-hidden="true" />
                      {t(`status.${column}` as MessageKey)} <span className="count">{items.length}</span>
                    </td>
                  </tr>,
                  ...items.flatMap((task) =>
                    [task, ...children(task)].map((row) => (
                      <tr key={row.id} className={row.parentId === null ? undefined : 'tasklist__child'}>
                        <td>
                          <a className="table__title" href={taskHref(row)} onClick={onLinkClick}>
                            {row.title}
                          </a>
                          {row.parentId === null ? (
                            row.subtasks.total > 0 ? (
                              <span className="count tasklist__sub">
                                {t('task.subtasks.count', { done: row.subtasks.total - row.subtasks.open, total: row.subtasks.total })}
                              </span>
                            ) : null
                          ) : (
                            // 하위 업무는 상위 업무의 열 아래에 두므로 자기 상태를 따로 적는다.
                            <span className="count tasklist__sub">{t(`status.${row.status}` as MessageKey)}</span>
                          )}
                        </td>
                        <td>
                          <Owner task={row} />
                        </td>
                        <td>
                          <span className={`pri pri--${row.priority === 'low' ? 'normal' : row.priority}`}>{t(`priority.${row.priority}` as MessageKey)}</span>
                        </td>
                        <td>
                          <Due task={row} today={today} />
                        </td>
                      </tr>
                    )),
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function Owner({ task }: { task: TaskCard }) {
  const { t } = useI18n();
  if (task.owner === null) {
    return (
      <span className="who">
        <span className="av av--none" aria-hidden="true" />
        <span>{t('task.owner.none')}</span>
      </span>
    );
  }
  return (
    <span className="who">
      <span className="av" aria-hidden="true">
        {initial(task.owner.displayName)}
      </span>
      <span>{task.owner.displayName}</span>
    </span>
  );
}

export function Due({ task, today }: { task: TaskCard; today: string }) {
  const { t, date } = useI18n();
  if (task.due === null) return <span>{t('task.due.none')}</span>;
  const open = task.status !== 'done' && task.status !== 'canceled';
  const late = open ? daysLate(task.due, today) : 0;
  if (late > 0) {
    return (
      <span className="is-late" title={date(task.due)}>
        {t('task.due.late', { days: late })}
      </span>
    );
  }
  if (open && task.due === today) return <span className="pri--high">{t('task.due.today')}</span>;
  return <span>{date(task.due)}</span>;
}

function Card({ task, href, today, busy, onMove }: { task: TaskCard; href: string; today: string; busy: boolean; onMove(status: Movable): void }) {
  const { t } = useI18n();
  // 내가 고칠 수 없는 업무에는 상태 메뉴를 보이지 않는다.
  const options = task.canEdit ? moves(task) : [];
  return (
    <article className="card">
      <h3 className="card__title">
        <a href={href} onClick={onLinkClick}>
          {task.title}
        </a>
      </h3>
      {options.length > 0 ? <StatusMenu task={task} options={options} busy={busy} onMove={onMove} /> : null}
      {task.subtasks.total > 0 ? (
        <p className="card__state card__state--idle">
          {t('task.subtasks.count', { done: task.subtasks.total - task.subtasks.open, total: task.subtasks.total })}
        </p>
      ) : null}
      <div className="card__foot">
        <Owner task={task} />
        <span className="card__meta">
          {task.priority === 'normal' ? null : (
            <span className={`pri pri--${task.priority === 'low' ? 'normal' : task.priority}`}>{t(`priority.${task.priority}` as MessageKey)}</span>
          )}
          {task.reviewRequired ? (
            <span title={t('task.reviewRequired')}>
              <ShieldCheck className="ic" aria-hidden="true" />
              <span className="sr">{t('task.reviewRequired')}</span>
            </span>
          ) : null}
          <Due task={task} today={today} />
        </span>
      </div>
    </article>
  );
}

/** 카드의 상태 메뉴. 끌어 옮기지 않아도 키보드와 클릭으로 다음 상태를 고른다. */
function StatusMenu({ task, options, busy, onMove }: { task: TaskCard; options: Movable[]; busy: boolean; onMove(status: Movable): void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
        if (event instanceof KeyboardEvent) root.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div ref={root}>
      <button
        className="card__menu"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('task.menu', { title: task.title })}
        disabled={busy}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis className="ic" aria-hidden="true" />
      </button>
      {open ? (
        <div className="pop pop--menu" id={menuId} role="menu">
          {options.map((status, index) => (
            <button
              key={status}
              type="button"
              role="menuitem"
              autoFocus={index === 0}
              onClick={() => {
                setOpen(false);
                onMove(status);
              }}
            >
              <i className={`stdot stdot--${DOT[status]}`} aria-hidden="true" />
              {t(moveLabel(task.status, status))}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 제목 한 줄로 바로 등록한다. 등록한 뒤에도 입력란을 그대로 두어 이어서 적을 수 있다. */
export function QuickAdd({ projectId, parentId, onAdded, onClose }: { projectId: string; parentId?: string; onAdded(): void; onClose?: () => void }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const inputId = useId();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sub = parentId !== undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '') return;
    setBusy(true);
    try {
      const task = await api.createTask(projectId, sub ? { title: trimmed, parentId } : { title: trimmed });
      setTitle('');
      toast(t('tasks.added', { title: task.title }));
      onAdded();
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  return (
    <form className="quickadd" onSubmit={(event) => void submit(event)}>
      <label className="sr" htmlFor={inputId}>
        {t(sub ? 'task.subtasks.add.label' : 'tasks.add.label')}
      </label>
      <input
        id={inputId}
        ref={input}
        className="inp quickadd__input"
        value={title}
        maxLength={200}
        autoComplete="off"
        autoFocus={!sub}
        placeholder={t(sub ? 'task.subtasks.add.placeholder' : 'tasks.add.placeholder')}
        onChange={(event) => setTitle(event.target.value)}
      />
      <button className="btn btn--primary" type="submit" disabled={busy || title.trim() === ''}>
        {t('tasks.add.submit')}
      </button>
      {onClose === undefined ? null : (
        <button className="btn btn--quiet" type="button" onClick={onClose} aria-label={t('tasks.add.close')}>
          <X className="ic" aria-hidden="true" />
        </button>
      )}
    </form>
  );
}
