import { CalendarDays, ChevronDown, ChevronRight, Columns3, Ellipsis, Hourglass, List, ListTree, MessageSquare, Pause, Plus, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, type Me, type Priority, type ProjectDetail, type TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick, useSearch } from '../lib/router.js';
import { Who } from '../ui/Avatar.js';
import { Board, BoardColumn, BoardLegend } from '../ui/Board.js';
import { Button } from '../ui/Button.js';
import { Count } from '../ui/Count.js';
import { DueDate } from '../ui/DueDate.js';
import { FilterBar, FilterGroup, FilterNote, FilterSearch, FilterSelect, FilterToggle } from '../ui/Filter.js';
import { IconButton } from '../ui/IconButton.js';
import { Input } from '../ui/Input.js';
import { Menu, MenuItem } from '../ui/Menu.js';
import { EmptyNote } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { PriorityDot, PriorityLabel } from '../ui/PriorityDot.js';
import { Segmented } from '../ui/Segmented.js';
import { StatusDot } from '../ui/StatusDot.js';
import { Table, TableCell, TableGroup, TableRow } from '../ui/Table.js';
import { Tag } from '../ui/Tag.js';
import { TaskCard as BoardCard, TaskCardChip, TaskCardInfo, TaskCardSub, TaskCardSubs } from '../ui/TaskCard.js';
import { TextLink } from '../ui/TextLink.js';
import { Calendar } from './Calendar.js';
import { activeCount, type DueFilter, EMPTY, type Filters, isOldDone, matchTask, parseFilters, RECENT_DONE_DAYS, STATUSES, toSearch } from './filters.js';
import { type Action, actionsOf, COLUMNS, daysLate, type Movable, TASK_DRAG, todayIn } from './rules.js';
import { Track, useActionText } from './steps.js';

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
      <Button variant="quiet" size="xs" onClick={() => setAllDone((current) => !current)}>
        {allDone ? t('tasks.done.recent', { days: RECENT_DONE_DAYS }) : t('tasks.done.more', { count: hidden })}
      </Button>
    ) : null;
  const setFilters = (next: Filters) => navigate(`${window.location.pathname}${toSearch(next)}`);

  return (
    <div className="flex flex-col gap-4">
      <PageHead
        title={t('nav.tasks')}
        actions={
          canWrite && !adding ? (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus className="size-4 flex-none" aria-hidden="true" />
              {t('tasks.add')}
            </Button>
          ) : null
        }
      >
        {/* 보기를 바꿔도 검색어와 필터가 따라가도록 주소의 ?뒤를 그대로 붙인다. */}
        <Segmented
          label={t('tasks.view.label')}
          onNavigate={onLinkClick}
          items={VIEWS.map((item) => ({
            href: `${base}${item.path}${search}`,
            label: t(item.label),
            icon: <item.icon className="size-4 flex-none" aria-hidden="true" />,
            current: view === item.id,
          }))}
        />
      </PageHead>

      <TaskFilters filters={filters} project={project} onChange={setFilters} shown={tasks.length} total={top.length} />

      {adding ? <QuickAdd projectId={project.id} onAdded={() => void reload()} onClose={() => setAdding(false)} /> : null}

      {top.length === 0 ? (
        <EmptyNote>{t(canWrite ? 'tasks.empty' : 'tasks.empty.readonly')}</EmptyNote>
      ) : tasks.length === 0 ? (
        <EmptyNote action={<Button onClick={() => setFilters(EMPTY)}>{t('filter.clear')}</Button>}>{t('filter.empty')}</EmptyNote>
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
        <div className="flex flex-col gap-2">
          {/* 제목 앞 원의 색이 무엇을 뜻하는지 알려 준다. */}
          <BoardLegend label={t('card.legend')}>
            {(['urgent', 'high', 'low'] as const).map((priority) => (
              <PriorityLabel key={priority} priority={priority}>
                {t(`priority.${priority}` as MessageKey)}
              </PriorityLabel>
            ))}
          </BoardLegend>
          <Board>
            {columns.map((column) => {
              const { items, total, hidden } = shownIn(column);
              return (
                <BoardColumn
                  key={column}
                  id={`col-${column}`}
                  status={column}
                  title={t(`status.${column}` as MessageKey)}
                  count={total}
                  over={over === column}
                  empty={t('tasks.col.empty')}
                  footer={column === 'done' ? doneToggle(hidden) : null}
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
                  {items.map((task) => (
                    <Card key={task.id} task={task} subtasks={childrenOf(task)} href={taskHref(task)} hrefOf={taskHref} today={today} busy={busy} writable={canWrite} onAct={(action) => void act(task, action)} />
                  ))}
                </BoardColumn>
              );
            })}
          </Board>
        </div>
      ) : (
        <Table
          framed
          columns={[
            { key: 'task', label: t('list.col.task') },
            { key: 'owner', label: t('list.col.owner') },
            { key: 'priority', label: t('list.col.priority') },
            { key: 'due', label: t('list.col.due') },
          ]}
        >
          {columns.flatMap((column) => {
            const { items, total, hidden } = shownIn(column);
            if (total === 0) return [];
            return [
              <TableGroup key={column} span={4}>
                <StatusDot status={column} />
                {t(`status.${column}` as MessageKey)}
                <Count value={total} />
                {column === 'done' ? doneToggle(hidden) : null}
              </TableGroup>,
              ...items.flatMap((task) =>
                [task, ...(folded.has(task.id) ? [] : children(task))].map((row) => (
                  <TableRow key={row.id}>
                    <TableCell main>
                      {/* 하위 업무가 있는 줄은 접고 펼 수 있다. 없는 줄도 같은 폭을 비워 제목의 시작 자리를 맞춘다. 하위 업무는 한 칸 들여 쓴다. */}
                      {row.parentId !== null ? (
                        <span className="flex h-ctl-sm w-12 flex-none items-center justify-end pr-1">
                          <StatusDot status={row.status} />
                        </span>
                      ) : children(row).length > 0 ? (
                        <IconButton
                          small
                          label={t(folded.has(row.id) ? 'task.subtasks.show' : 'task.subtasks.hide', { title: row.title })}
                          aria-expanded={!folded.has(row.id)}
                          onClick={() =>
                            setFolded((current) => {
                              const next = new Set(current);
                              if (next.has(row.id)) next.delete(row.id);
                              else next.add(row.id);
                              return next;
                            })
                          }
                        >
                          {folded.has(row.id) ? <ChevronRight className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
                        </IconButton>
                      ) : (
                        <span className="size-ctl-sm flex-none" aria-hidden="true" />
                      )}
                      <span className="min-w-0">
                        <TextLink quiet area href={taskHref(row)} onClick={onLinkClick}>
                          {row.title}
                        </TextLink>
                      </span>
                      {row.parentId === null ? (
                        row.subtasks.total > 0 ? (
                          <Tag>{t('task.subtasks.count', { done: row.subtasks.total - row.subtasks.open, total: row.subtasks.total })}</Tag>
                        ) : null
                      ) : (
                        // 하위 업무는 상위 업무의 열 아래에 두므로 자기 상태를 따로 적는다.
                        <Tag tone="line">{t(`status.${row.status}` as MessageKey)}</Tag>
                      )}
                    </TableCell>
                    <TableCell>
                      <Owner task={row} />
                    </TableCell>
                    <TableCell>
                      <PriorityLabel priority={row.priority}>{t(`priority.${row.priority}` as MessageKey)}</PriorityLabel>
                    </TableCell>
                    <TableCell>
                      <Due task={row} today={today} />
                    </TableCell>
                  </TableRow>
                )),
              ),
            ];
          })}
        </Table>
      )}
    </div>
  );
}

export function Owner({ task }: { task: TaskCard }) {
  const { t } = useI18n();
  return <Who name={task.owner?.displayName ?? null} none={t('task.owner.none')} />;
}

/** 마감 표시. 끝난 업무는 마감 대신 끝낸 날짜를 보여 준다. 마감이 없으면 quiet일 때 아무것도 그리지 않는다. */
export function Due({ task, today, quiet = false }: { task: TaskCard; today: string; quiet?: boolean }) {
  const { t, date } = useI18n();
  if (task.status === 'done' && task.closedAt !== null) return <DueDate>{t('task.closed.done', { date: date(task.closedAt) })}</DueDate>;
  if (task.due === null) return quiet ? null : <DueDate>{t('task.due.none')}</DueDate>;
  const open = task.status !== 'done' && task.status !== 'canceled';
  const late = open ? daysLate(task.due, today) : 0;
  if (late > 0) {
    return (
      <DueDate tone="late" title={date(task.due)}>
        {t('task.due.late', { days: late })}
      </DueDate>
    );
  }
  if (open && task.due === today) return <DueDate tone="strong">{t('task.due.today')}</DueDate>;
  return <DueDate>{date(task.due)}</DueDate>;
}

const chipIconClass = 'size-3 flex-none';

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
    <BoardCard
      taskId={task.id}
      title={task.title}
      href={href}
      onNavigate={onLinkClick}
      // 우선순위는 제목 앞의 작은 색 원으로 보여 준다. 보통은 그리지 않는다. 화면을 읽어 주는 도구에는 말로 알린다.
      mark={task.priority === 'normal' ? null : <PriorityDot priority={task.priority} label={t('card.priority', { priority: t(`priority.${task.priority}` as MessageKey) })} />}
      menu={actions.length > 0 ? <ActionMenu task={task} actions={actions} busy={busy} onAct={onAct} /> : null}
      // 옮기거나 순서를 바꿀 수 있는 카드만 끌 수 있다. 끌지 않아도 메뉴로 같은 일을 할 수 있다.
      draggable={writable && (actions.length > 0 || task.canEdit)}
      onDragStart={(event) => {
        event.dataTransfer.setData(TASK_DRAG, task.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <div className="mt-2">
        <Track task={task} />
      </div>
      {/* 정보 한 줄. 순서는 늘 같다: 기간 → 하위 업무 → 알림 → 담당자. 없는 것은 그리지 않는다. 담당자는 이름 첫 글자만 보인다. */}
      <TaskCardInfo
        period={
          <DueDate icon tone={period.late ? 'late' : 'strong'}>
            {period.text}
          </DueDate>
        }
        owner={task.owner?.displayName ?? null}
        ownerLabel={task.owner?.displayName ?? t('task.owner.none')}
      >
        {task.subtasks.total > 0 ? (
          <TaskCardChip icon={<ListTree className={chipIconClass} aria-hidden="true" />} label={t('card.subtasks')} expanded={subsOpen} onToggle={() => setSubsOpen((current) => !current)}>
            {task.subtasks.total - task.subtasks.open}/{task.subtasks.total}
          </TaskCardChip>
        ) : null}
        {task.onHold ? <TaskCardChip tone="stop" icon={<Pause className={chipIconClass} aria-hidden="true" />} label={t('task.hold.badge')} /> : null}
        {task.openRequests > 0 ? (
          <TaskCardChip tone="turn" icon={<MessageSquare className={chipIconClass} aria-hidden="true" />} label={t('requests.open', { count: task.openRequests })}>
            {task.openRequests}
          </TaskCardChip>
        ) : null}
        {task.waitingOn > 0 && task.status === 'todo' ? (
          <TaskCardChip icon={<Hourglass className={chipIconClass} aria-hidden="true" />} label={t('task.links.waiting', { count: task.waitingOn })}>
            {task.waitingOn}
          </TaskCardChip>
        ) : null}
        {task.reviewRequired ? <TaskCardChip icon={<ShieldCheck className={chipIconClass} aria-hidden="true" />} label={t('task.reviewRequired')} /> : null}
      </TaskCardInfo>
      {/* 상위 업무를 열지 않고도 하위 업무와 그 상태를 볼 수 있게 카드 아래로 펼친다. */}
      {subsOpen && task.subtasks.total > 0 ? (
        <TaskCardSubs>
          {subtasks.map((child) => (
            <TaskCardSub
              key={child.id}
              lead={<StatusDot status={child.status} />}
              title={child.title}
              href={hrefOf(child)}
              onNavigate={onLinkClick}
              note={`${t(`status.${child.status}` as MessageKey)}${child.owner === null ? '' : `, ${child.owner.displayName}`}`}
            />
          ))}
        </TaskCardSubs>
      ) : null}
    </BoardCard>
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
    <div className="relative" ref={root}>
      <IconButton small label={t('task.menu', { title: task.title })} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={busy} onClick={() => setOpen((value) => !value)}>
        <Ellipsis className="size-4" aria-hidden="true" />
      </IconButton>
      {open ? (
        <Menu id={menuId} label={t('task.menu', { title: task.title })} align="end">
          {actions.map((action, index) => (
            <MenuItem
              key={action.kind}
              autoFocus={index === 0}
              onSelect={() => {
                setOpen(false);
                onAct(action);
              }}
            >
              <StatusDot status={action.column} />
              {actionText.label(action)}
            </MenuItem>
          ))}
        </Menu>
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
      document.getElementById(inputId)?.focus();
    }
  }

  return (
    <form className="flex items-center gap-2" onSubmit={(event) => void submit(event)}>
      <div className="min-w-0 flex-1">
        <Input
          id={inputId}
          aria-label={t(sub ? 'task.subtasks.add.label' : 'tasks.add.label')}
          value={title}
          maxLength={200}
          autoComplete="off"
          autoFocus={!sub}
          placeholder={t(sub ? 'task.subtasks.add.placeholder' : 'tasks.add.placeholder')}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <Button variant="primary" type="submit" disabled={busy || title.trim() === ''}>
        {t('tasks.add.submit')}
      </Button>
      {onClose === undefined ? null : (
        <IconButton label={t('tasks.add.close')} onClick={onClose}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      )}
    </form>
  );
}

/** 검색과 필터. 모든 보기에서 같은 자리에 같은 모양으로 둔다. 좁은 화면에서는 검색을 윗줄에 두고 필터는 옆으로 민다. */
function TaskFilters({ filters, project, onChange, shown, total }: { filters: Filters; project: ProjectDetail; onChange(next: Filters): void; shown: number; total: number }) {
  const { t } = useI18n();
  const active = activeCount(filters);
  // 글자를 칠 때마다 주소를 바꾸면 한글 조합이 끊길 수 있어, 입력란은 따로 값을 들고 있다가 주소와 맞춘다.
  const [text, setText] = useState(filters.q);
  useEffect(() => {
    setText((current) => (current.trim() === filters.q ? current : filters.q));
  }, [filters.q]);
  const owners = project.members;
  const ownerName = filters.owner === '' ? t('filter.all') : filters.owner === 'me' ? t('filter.owner.me') : filters.owner === 'none' ? t('filter.owner.none') : (owners.find((member) => member.id === filters.owner)?.displayName ?? t('filter.all'));

  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2" role="search">
      <div className="w-full flex-none sm:max-w-search">
        <FilterSearch
          label={t('filter.search')}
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
      </div>
      <FilterBar>
        <FilterSelect label={t('filter.owner')} shown={ownerName} active={filters.owner !== ''} value={filters.owner} onChange={(event) => onChange({ ...filters, owner: event.target.value })}>
          <option value="">{t('filter.all')}</option>
          <option value="me">{t('filter.owner.me')}</option>
          <option value="none">{t('filter.owner.none')}</option>
          {owners.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label={t('filter.priority')}
          shown={filters.priority === '' ? t('filter.all') : t(`priority.${filters.priority}` as MessageKey)}
          active={filters.priority !== ''}
          value={filters.priority}
          onChange={(event) => onChange({ ...filters, priority: event.target.value as Priority | '' })}
        >
          <option value="">{t('filter.all')}</option>
          {(['urgent', 'high', 'normal', 'low'] as const).map((priority) => (
            <option key={priority} value={priority}>
              {t(`priority.${priority}` as MessageKey)}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label={t('filter.due')}
          shown={filters.due === '' ? t('filter.all') : t(`filter.due.${filters.due}` as MessageKey)}
          active={filters.due !== ''}
          value={filters.due}
          onChange={(event) => onChange({ ...filters, due: event.target.value as DueFilter })}
        >
          <option value="">{t('filter.all')}</option>
          {(['late', 'today', 'week', 'none'] as const).map((due) => (
            <option key={due} value={due}>
              {t(`filter.due.${due}` as MessageKey)}
            </option>
          ))}
        </FilterSelect>
        {/* 상태는 여러 개를 고를 수 있다. 아무것도 고르지 않으면 전체다. */}
        <FilterGroup label={t('filter.status')}>
          {STATUSES.map((status) => {
            const on = filters.status.includes(status);
            return (
              <FilterToggle key={status} pressed={on} onClick={() => onChange({ ...filters, status: on ? filters.status.filter((item) => item !== status) : [...filters.status, status] })}>
                <StatusDot status={status} />
                {t(`status.${status}` as MessageKey)}
              </FilterToggle>
            );
          })}
        </FilterGroup>
      </FilterBar>
      {active > 0 ? (
        <div className="flex items-center gap-2">
          <Button variant="quiet" size="xs" onClick={() => onChange(EMPTY)}>
            <X className="size-3 flex-none" aria-hidden="true" />
            {t('filter.clear')}
          </Button>
          <FilterNote>{t('filter.result', { shown, total })}</FilterNote>
        </div>
      ) : null}
    </div>
  );
}
