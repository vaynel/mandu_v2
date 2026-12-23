import { CalendarDays, ChevronDown, ChevronRight, Columns3, Ellipsis, Hourglass, List, ListTree, MessageSquare, Pause, Plus, Search, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { initial, LoadState, PageHead, useLoad, useToast } from '../components.js';
import { api, type Me, type Priority, type ProjectDetail, type TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick, useSearch } from '../lib/router.js';
import { Calendar } from './Calendar.js';
import { activeCount, type DueFilter, EMPTY, type Filters, isOldDone, matchTask, parseFilters, RECENT_DONE_DAYS, STATUSES, toSearch } from './filters.js';
import { type Action, actionsOf, COLUMNS, daysLate, type Movable, TASK_DRAG, todayIn } from './rules.js';
import { Track, useActionText } from './steps.js';

// 시안의 상태 점 색 이름. 진행 중만 이름이 다르다.
const DOT: Record<Movable, string> = { todo: 'todo', active: 'doing', review: 'review', done: 'done' };

/** 날짜를 카드에 들어가는 짧은 모양(월/일)으로 바꾼다. */
const shortDate = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;

/** 카드에 보일 기간. 끝난 업무는 끝난 날, 지연이면 며칠 지연인지, 그 밖에는 시작일과 마감일. */
function periodOf(task: TaskCard, today: string, t: (key: MessageKey, values?: Record<string, string | number>) => string): { text: string; late: boolean } {
  if (task.status === 'done' && task.closedAt !== null) return { text: t('task.closed.done', { date: shortDate(task.closedAt) }), late: false };
  const open = task.status !== 'done' && task.status !== 'canceled';
  if (open && task.due !== null && daysLate(task.due, today) > 0) return { text: t('task.due.late', { days: daysLate(task.due, today) }), late: true };
  if (task.start !== null && task.due !== null) return { text: `${shortDate(task.start)} ~ ${shortDate(task.due)}`, late: false };
  if (task.due !== null) return { text: open && task.due === today ? t('task.due.today') : t('card.period.due', { date: shortDate(task.due) }), late: false };
  if (task.start !== null) return { text: t('card.period.start', { date: shortDate(task.start) }), late: false };
  return { text: t('card.period.none'), late: false };
}

/** 동작 하나를 서버에 보낼 변경으로 바꾼다. */
export function changeOf(action: Action): { status: 'todo' | 'active' } | { step: 'next' | 'back' } {
  if (action.kind === 'start') return { status: 'active' };
  if (action.kind === 'unstart') return { status: 'todo' };
  return { step: action.kind };
}

type View = 'board' | 'list' | 'calendar';
const VIEWS: Array<{ id: View; label: MessageKey; icon: typeof List; path: string }> = [
  { id: 'list', label: 'tasks.view.list', icon: List, path: '/list' },
  { id: 'board', label: 'tasks.view.board', icon: Columns3, path: '' },
  { id: 'calendar', label: 'tasks.view.calendar', icon: CalendarDays, path: '/calendar' },
];

/** 프로젝트의 업무. 목록, 칸반, 달력은 같은 자료와 같은 검색과 필터를 다르게 보여 준다. */
export function Tasks({ me, project, view }: { me: Me; project: ProjectDetail; view: View }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const actionText = useActionText();
  const { result, reload } = useLoad(() => api.tasks(project.id), project.id);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState<Movable | null>(null);
  // 목록에서 하위 업무를 접어 둔 상위 업무.
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // 끝난 지 오래된 업무는 기본으로 접어 둔다. 눌러서 펼치거나, 제목으로 찾을 때는 접지 않는다.
  const [allDone, setAllDone] = useState(false);
  const search = useSearch();
  const filters = useMemo(() => parseFilters(search), [search]);
  const canWrite = project.state === 'active';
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

  async function act(task: TaskCard, action: Action) {
    setBusy(true);
    try {
      await api.updateTask(task, changeOf(action));
      toast(actionText.done(action, task.title));
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
    // 실패했을 때도 최신 상태로 맞춘다. 실패한 이동은 원래 자리로 돌아간다.
    await reload();
  }

  /**
   * 카드를 끌어다 놓았을 때. 같은 열이면 순서를 바꾸고, 다른 열이면 지금 단계에서 그 열로 가는 동작이 있을 때만 옮긴다.
   * 열을 건너뛰는 이동은 없으므로, 갈 수 없는 열에 놓으면 이유를 알리고 그대로 둔다.
   */
  async function drop(taskId: string, column: Movable, beforeId: string | null) {
    const task = all.find((item) => item.id === taskId);
    if (task === undefined || task.id === beforeId) return;
    if (task.status !== column) {
      const action = actionsOf(task).find((item) => item.column === column);
      if (action === undefined) toast(t('drag.notAllowed'));
      else await act(task, action);
      return;
    }
    if (!task.canEdit) return;
    setBusy(true);
    try {
      await api.updateTask(task, { before: beforeId });
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
    await reload();
  }

  const taskHref = (task: TaskCard) => `${base}/tasks/${task.id}`;
  const foldDone = !allDone && filters.q === '';
  // 상태를 골랐으면 고른 상태의 열(묶음)만 보여 준다.
  const columns = filters.status.length === 0 ? COLUMNS : COLUMNS.filter((column) => filters.status.includes(column));
  /** 그 열에서 지금 보여 줄 업무와, 접어 둔 오래된 완료의 수. */
  const shownIn = (column: Movable) => {
    const items = tasks.filter((task) => task.status === column);
    if (column !== 'done' || !foldDone) return { items, total: items.length, hidden: 0 };
    const recent = items.filter((task) => !isOldDone(task, today));
    return { items: recent, total: items.length, hidden: items.length - recent.length };
  };
  const doneToggle = (hidden: number) =>
    hidden > 0 || (allDone && filters.q === '') ? (
      <button className="btn btn--quiet btn--xs col__more" type="button" onClick={() => setAllDone((current) => !current)}>
        {allDone ? t('tasks.done.recent', { days: RECENT_DONE_DAYS }) : t('tasks.done.more', { count: hidden })}
      </button>
    ) : null;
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
        <>
        {/* 제목 앞 원의 색이 무엇을 뜻하는지 알려 준다. */}
        <p className="prilegend">
          <span className="prilegend__label">{t('card.legend')}</span>
          {(['urgent', 'high', 'low'] as const).map((priority) => (
            <span key={priority} className="prilegend__item">
              <i className={`pridot pridot--${priority}`} aria-hidden="true" />
              {t(`priority.${priority}` as MessageKey)}
            </span>
          ))}
        </p>
        <div className="board">
          {columns.map((column) => {
            const { items, total, hidden } = shownIn(column);
            return (
              <section
                className={over === column ? 'col is-over' : 'col'}
                key={column}
                aria-labelledby={`col-${column}`}
                onDragOver={(event) => {
                  if (!canWrite || busy) return;
                  event.preventDefault();
                  setOver(column);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((current) => (current === column ? null : current));
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setOver(null);
                  // 카드 위에 놓으면 그 카드 앞으로, 열의 빈 곳에 놓으면 맨 끝으로 보낸다.
                  const target = (event.target as HTMLElement).closest('[data-task]');
                  void drop(event.dataTransfer.getData(TASK_DRAG), column, target?.getAttribute('data-task') ?? null);
                }}
              >
                <header className="col__head">
                  <i className={`stdot stdot--${DOT[column]}`} aria-hidden="true" />
                  <h2 id={`col-${column}`}>{t(`status.${column}` as MessageKey)}</h2>
                  <span className="count">{total}</span>
                </header>
                <div className="col__cards">
                  {total === 0 ? (
                    <p className="col__empty">{t('tasks.col.empty')}</p>
                  ) : (
                    items.map((task) => (
                      <Card key={task.id} task={task} subtasks={childrenOf(task)} href={taskHref(task)} hrefOf={taskHref} today={today} busy={busy} writable={canWrite} onAct={(action) => void act(task, action)} />
                    ))
                  )}
                  {column === 'done' ? doneToggle(hidden) : null}
                </div>
              </section>
            );
          })}
        </div>
        </>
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
              {columns.flatMap((column) => {
                const { items, total, hidden } = shownIn(column);
                if (total === 0) return [];
                return [
                  <tr className="group" key={column}>
                    <td colSpan={4}>
                      <i className={`stdot stdot--${DOT[column]}`} aria-hidden="true" />
                      {t(`status.${column}` as MessageKey)} <span className="count">{total}</span>
                      {column === 'done' ? doneToggle(hidden) : null}
                    </td>
                  </tr>,
                  ...items.flatMap((task) =>
                    [task, ...(folded.has(task.id) ? [] : children(task))].map((row) => (
                      <tr key={row.id} className={row.parentId === null ? undefined : 'tasklist__child'}>
                        <td>
                          {/* 하위 업무가 있는 줄은 접고 펼 수 있다. 없는 줄도 같은 폭을 비워 제목의 시작 자리를 맞춘다. */}
                          {row.parentId !== null ? (
                            <i className={`stdot stdot--${DOT[row.status as Movable] ?? 'todo'} tasklist__dot`} aria-hidden="true" />
                          ) : children(row).length > 0 ? (
                            <button
                              className="tasklist__fold"
                              type="button"
                              aria-expanded={!folded.has(row.id)}
                              aria-label={t(folded.has(row.id) ? 'task.subtasks.show' : 'task.subtasks.hide', { title: row.title })}
                              onClick={() =>
                                setFolded((current) => {
                                  const next = new Set(current);
                                  if (next.has(row.id)) next.delete(row.id);
                                  else next.add(row.id);
                                  return next;
                                })
                              }
                            >
                              {folded.has(row.id) ? <ChevronRight className="ic" aria-hidden="true" /> : <ChevronDown className="ic" aria-hidden="true" />}
                            </button>
                          ) : (
                            <span className="tasklist__fold" aria-hidden="true" />
                          )}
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
      <span title={task.owner.displayName}>{task.owner.displayName}</span>
    </span>
  );
}

/** 마감 표시. 끝난 업무는 마감 대신 끝낸 날짜를 보여 준다. 마감이 없으면 quiet일 때 아무것도 그리지 않는다. */
export function Due({ task, today, quiet = false }: { task: TaskCard; today: string; quiet?: boolean }) {
  const { t, date } = useI18n();
  if (task.status === 'done' && task.closedAt !== null) return <span>{t('task.closed.done', { date: date(task.closedAt) })}</span>;
  if (task.due === null) return quiet ? null : <span>{t('task.due.none')}</span>;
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

function Card({
  task,
  subtasks,
  href,
  hrefOf,
  today,
  busy,
  writable,
  onAct,
}: {
  task: TaskCard;
  subtasks: TaskCard[];
  href: string;
  hrefOf(task: TaskCard): string;
  today: string;
  busy: boolean;
  writable: boolean;
  onAct(action: Action): void;
}) {
  const { t } = useI18n();
  // 내가 할 수 있는 동작이 있는 업무에만 메뉴를 보인다.
  const actions = writable ? actionsOf(task) : [];
  const [subsOpen, setSubsOpen] = useState(false);
  const period = periodOf(task, today, t);
  return (
    <article
      className="card"
      data-task={task.id}
      // 옮기거나 순서를 바꿀 수 있는 카드만 끌 수 있다. 끌지 않아도 메뉴로 같은 일을 할 수 있다.
      draggable={writable && (actions.length > 0 || task.canEdit)}
      onDragStart={(event) => {
        event.dataTransfer.setData(TASK_DRAG, task.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <h3 className="card__title">
        {/* 우선순위는 제목 앞의 작은 색 원으로 보여 준다. 보통은 그리지 않는다. 화면을 읽어 주는 도구에는 말로 알린다. */}
        {task.priority === 'normal' ? null : (
          <span className={`pridot pridot--${task.priority}`} title={t('card.priority', { priority: t(`priority.${task.priority}` as MessageKey) })}>
            <span className="sr">{t('card.priority', { priority: t(`priority.${task.priority}` as MessageKey) })}: </span>
          </span>
        )}
        <a href={href} onClick={onLinkClick}>
          {task.title}
        </a>
      </h3>
      {actions.length > 0 ? <ActionMenu task={task} actions={actions} busy={busy} onAct={onAct} /> : null}
      <Track task={task} />
      {/* 정보 한 줄. 순서는 늘 같다: 기간 → 하위 업무 → 알림 → 담당자. 없는 것은 그리지 않는다. */}
      <div className="card__info">
        <span className={`card__period${period.late ? ' is-late' : ''}`}>
          <CalendarDays className="ic" aria-hidden="true" />
          {period.text}
        </span>
        {task.subtasks.total > 0 ? (
          <button className="card__chip card__chip--button" type="button" aria-expanded={subsOpen} onClick={() => setSubsOpen((current) => !current)}>
            <ListTree className="ic" aria-hidden="true" />
            <span className="sr">{t('card.subtasks')} </span>
            {task.subtasks.total - task.subtasks.open}/{task.subtasks.total}
          </button>
        ) : null}
        {task.onHold ? (
          <span className="card__chip card__chip--stop" title={t('task.hold.badge')}>
            <Pause className="ic" aria-hidden="true" />
            <span className="sr">{t('task.hold.badge')}</span>
          </span>
        ) : null}
        {task.openRequests > 0 ? (
          <span className="card__chip card__chip--turn" title={t('requests.open', { count: task.openRequests })}>
            <MessageSquare className="ic" aria-hidden="true" />
            <span className="sr">{t('requests.open', { count: task.openRequests })}</span>
            <span aria-hidden="true">{task.openRequests}</span>
          </span>
        ) : null}
        {task.waitingOn > 0 && task.status === 'todo' ? (
          <span className="card__chip" title={t('task.links.waiting', { count: task.waitingOn })}>
            <Hourglass className="ic" aria-hidden="true" />
            <span className="sr">{t('task.links.waiting', { count: task.waitingOn })}</span>
            <span aria-hidden="true">{task.waitingOn}</span>
          </span>
        ) : null}
        {task.reviewRequired ? (
          <span className="card__chip" title={t('task.reviewRequired')}>
            <ShieldCheck className="ic" aria-hidden="true" />
            <span className="sr">{t('task.reviewRequired')}</span>
          </span>
        ) : null}
        {/* 담당자는 이름 첫 글자만. 전체 이름은 마우스를 올리거나 상세에서 본다. */}
        {task.owner === null ? (
          <span className="av av--none card__owner" title={t('task.owner.none')}>
            <span className="sr">{t('task.owner.none')}</span>
          </span>
        ) : (
          <span className="av card__owner" title={task.owner.displayName}>
            <span aria-hidden="true">{initial(task.owner.displayName)}</span>
            <span className="sr">{task.owner.displayName}</span>
          </span>
        )}
      </div>
      {/* 상위 업무를 열지 않고도 하위 업무와 그 상태를 볼 수 있게 카드 아래로 펼친다. */}
      {subsOpen && task.subtasks.total > 0 ? (
        <ul className="card__subs">
          {subtasks.map((child) => (
            <li key={child.id}>
              <i className={`stdot stdot--${DOT[child.status as Movable] ?? 'todo'}`} aria-hidden="true" />
              <a href={hrefOf(child)} onClick={onLinkClick}>
                {child.title}
              </a>
              <small>
                {t(`status.${child.status}` as MessageKey)}
                {child.owner === null ? null : `, ${child.owner.displayName}`}
              </small>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

/** 카드의 동작 메뉴. 끌어 옮기지 않아도 키보드와 클릭으로 다음 단계를 고른다. */
function ActionMenu({ task, actions, busy, onAct }: { task: TaskCard; actions: Action[]; busy: boolean; onAct(action: Action): void }) {
  const { t } = useI18n();
  const actionText = useActionText();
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
          {actions.map((action, index) => (
            <button
              key={action.kind}
              type="button"
              role="menuitem"
              autoFocus={index === 0}
              onClick={() => {
                setOpen(false);
                onAct(action);
              }}
            >
              <i className={`stdot stdot--${DOT[action.column]}`} aria-hidden="true" />
              {actionText.label(action)}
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
  const owners = project.members;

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
      {/* 상태는 여러 개를 고를 수 있다. 아무것도 고르지 않으면 전체다. */}
      <div className="statuspick" role="group" aria-label={t('filter.status')}>
        {STATUSES.map((status) => {
          const on = filters.status.includes(status);
          return (
            <button
              key={status}
              className="statuspick__item"
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ ...filters, status: on ? filters.status.filter((item) => item !== status) : [...filters.status, status] })}
            >
              <i className={`stdot stdot--${DOT[status]}`} aria-hidden="true" />
              {t(`status.${status}` as MessageKey)}
            </button>
          );
        })}
      </div>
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
