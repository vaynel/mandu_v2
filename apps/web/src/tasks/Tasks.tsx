import { CalendarDays, Columns3, Ellipsis, List, Plus, Search, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { initial, LoadState, PageHead, useLoad, useToast } from '../components.js';
import { api, type Me, type Priority, type ProjectDetail, type TaskCard, type TaskStatus } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick, useSearch } from '../lib/router.js';
import { Calendar } from './Calendar.js';
import { activeCount, type DueFilter, EMPTY, type Filters, matchTask, parseFilters, toSearch } from './filters.js';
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

type View = 'board' | 'list' | 'calendar';
const VIEWS: Array<{ id: View; label: MessageKey; icon: typeof List; path: string }> = [
  { id: 'list', label: 'tasks.view.list', icon: List, path: '/list' },
  { id: 'board', label: 'tasks.view.board', icon: Columns3, path: '' },
  { id: 'calendar', label: 'tasks.view.calendar', icon: CalendarDays, path: '/calendar' },
];

/** 프로젝트의 업무. 목록, 칸반, 달력은 같은 자료와 같은 검색·필터를 다르게 보여 준다. */
export function Tasks({ me, project, view }: { me: Me; project: ProjectDetail; view: View }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { result, reload } = useLoad(() => api.tasks(project.id), project.id);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const search = useSearch();
  const filters = useMemo(() => parseFilters(search), [search]);
  const canWrite = project.state === 'active' && project.role !== 'viewer';
  const today = useMemo(() => todayIn(project.timeZone), [project.timeZone]);
  const base = `/projects/${project.id}`;

  if (result.state !== 'ready') return <LoadState result={result} retry={() => void reload()} />;
  const all = result.data;
  const context = { today, me: me.id };
  const childrenOf = (parent: TaskCard) => all.filter((task) => task.parentId === parent.id);
  const filtering = activeCount(filters) > 0;
  // 칸반과 목록의 줄은 상위 업무다. 상위 업무는 자신이나 하위 업무 중 하나가 조건에 맞으면 보인다.
  const top = all.filter((task) => task.parentId === null);
  const tasks = filtering ? top.filter((task) => matchTask(task, filters, context) || childrenOf(task).some((child) => matchTask(child, filters, context))) : top;
  // 목록에서 조건을 걸었을 때는 조건에 맞는 하위 업무만 들여 쓴다.
  const children = (parent: TaskCard) => (filtering ? childrenOf(parent).filter((child) => matchTask(child, filters, context)) : childrenOf(parent));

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

  const taskHref = (task: TaskCard) => `${base}/tasks/${task.id}`;
  const setFilters = (next: Filters) => navigate(`${window.location.pathname}${toSearch(next)}`);

  return (
    <>
      <PageHead
        title={t('nav.tasks')}
        actions={
          canWrite && !adding ? (
            <button className="btn btn--primary" type="button" onClick={() => setAdding(true)}>
              <Plus className="ic" aria-hidden="true" />
              {t('tasks.add')}
            </button>
          ) : null
        }
      >
        {/* 보기를 바꿔도 검색어와 필터가 따라가도록 주소의 ?뒤를 그대로 붙인다. */}
        <nav className="seg" aria-label={t('tasks.view.label')}>
          {VIEWS.map((item) => (
            <a key={item.id} href={`${base}${item.path}${search}`} onClick={onLinkClick} aria-current={view === item.id ? 'page' : undefined}>
              <item.icon className="ic" aria-hidden="true" />
              {t(item.label)}
            </a>
          ))}
        </nav>
      </PageHead>

      <FilterBar filters={filters} project={project} onChange={setFilters} shown={tasks.length} total={top.length} />

      {adding ? <QuickAdd projectId={project.id} onAdded={() => void reload()} onClose={() => setAdding(false)} /> : null}

      {top.length === 0 ? (
        <section className="panel">
          <div className="panel__body emptynote">
            <p>{t(canWrite ? 'tasks.empty' : 'tasks.empty.readonly')}</p>
          </div>
        </section>
      ) : tasks.length === 0 ? (
        <section className="panel">
          <div className="panel__body emptynote emptynote--action">
            <p>{t('filter.empty')}</p>
            <button className="btn" type="button" onClick={() => setFilters(EMPTY)}>
              {t('filter.clear')}
            </button>
          </div>
        </section>
      ) : view === 'calendar' ? (
        <Calendar
          tasks={filtering ? all.filter((task) => matchTask(task, filters, context)) : all}
          today={today}
          taskHref={taskHref}
          busy={busy}
          onMoveDue={(task, due) => {
            setBusy(true);
            void api
              .updateTask(task, { due })
              .catch((error: unknown) => toast(errorText(error)))
              .finally(() => {
                setBusy(false);
                void reload();
              });
          }}
        />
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

/** 검색바와 필터. 모든 보기에서 같은 자리에 같은 모양으로 둔다. */
function FilterBar({ filters, project, onChange, shown, total }: { filters: Filters; project: ProjectDetail; onChange(next: Filters): void; shown: number; total: number }) {
  const { t } = useI18n();
  const searchId = useId();
  const active = activeCount(filters);
  // 글자를 칠 때마다 주소를 바꾸면 한글 조합이 끊길 수 있어, 입력란은 따로 값을 들고 있다가 주소와 맞춘다.
  const [text, setText] = useState(filters.q);
  useEffect(() => {
    setText((current) => (current.trim() === filters.q ? current : filters.q));
  }, [filters.q]);
  const owners = project.members.filter((member) => member.role !== 'viewer');

  return (
    <div className="toolbar" role="search">
      <label className="searchbox" htmlFor={searchId}>
        <Search className="ic" aria-hidden="true" />
        <span className="sr">{t('filter.search')}</span>
        <input
          id={searchId}
          type="search"
          value={text}
          autoComplete="off"
          placeholder={t('filter.search.placeholder')}
          onChange={(event) => {
            setText(event.target.value);
            // 한글을 조합하는 중에는 주소를 바꾸지 않고, 글자가 확정되면 반영한다.
            if (!(event.nativeEvent as InputEvent).isComposing) onChange({ ...filters, q: event.target.value });
          }}
          onCompositionEnd={(event) => onChange({ ...filters, q: event.currentTarget.value })}
        />
      </label>
      <Pick label={t('filter.owner')} value={filters.owner} onChange={(owner) => onChange({ ...filters, owner })}>
        <option value="">{t('filter.all')}</option>
        <option value="me">{t('filter.owner.me')}</option>
        <option value="none">{t('filter.owner.none')}</option>
        {owners.map((member) => (
          <option key={member.id} value={member.id}>
            {member.displayName}
          </option>
        ))}
      </Pick>
      <Pick label={t('filter.priority')} value={filters.priority} onChange={(priority) => onChange({ ...filters, priority: priority as Priority | '' })}>
        <option value="">{t('filter.all')}</option>
        {(['urgent', 'high', 'normal', 'low'] as const).map((priority) => (
          <option key={priority} value={priority}>
            {t(`priority.${priority}` as MessageKey)}
          </option>
        ))}
      </Pick>
      <Pick label={t('filter.due')} value={filters.due} onChange={(due) => onChange({ ...filters, due: due as DueFilter })}>
        <option value="">{t('filter.all')}</option>
        {(['late', 'today', 'week', 'none'] as const).map((due) => (
          <option key={due} value={due}>
            {t(`filter.due.${due}` as MessageKey)}
          </option>
        ))}
      </Pick>
      {active > 0 ? (
        <>
          <button className="btn btn--quiet btn--xs" type="button" onClick={() => onChange(EMPTY)}>
            <X className="ic" aria-hidden="true" />
            {t('filter.clear')}
          </button>
          <span className="toolbar__note" role="status">
            {t('filter.result', { shown, total })}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** 필터 하나. 이름과 고른 값을 한 덩어리로 보여 주는 선택 상자다. */
function Pick({ label, value, onChange, children }: { label: string; value: string; onChange(value: string): void; children: ReactNode }) {
  const id = useId();
  return (
    <label className={value === '' ? 'filter filter--pick' : 'filter filter--pick is-on'} htmlFor={id}>
      <span>{label}</span>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
    </label>
  );
}
