import { ChevronLeft } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { LoadState, useConfirm, useLoad, useToast } from '../components.js';
import { api, ApiError, type Priority, type ProjectDetail, type TaskChanges, type TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { ChangeRequests, History } from './History.js';
import { Links } from './Links.js';
import { actionsOf, daysLate, todayIn } from './rules.js';
import { Prose } from './Prose.js';
import { Shots } from './Shots.js';
import { Flow, useActionText } from './steps.js';
import { changeOf, Due, Owner, QuickAdd } from './Tasks.js';

const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low'];
type TabKey = 'detail' | 'result' | 'sub' | 'links' | 'requests' | 'history';

interface Draft {
  title: string;
  goal: string;
  criteria: string;
  result: string;
  ownerId: string;
  priority: Priority;
  start: string;
  due: string;
  reviewRequired: boolean;
  docsRequired: boolean;
}

function draftOf(task: TaskDetail): Draft {
  return {
    title: task.title,
    goal: task.goal,
    criteria: task.criteria,
    result: task.result,
    ownerId: task.owner?.id ?? '',
    priority: task.priority,
    start: task.start ?? '',
    due: task.due ?? '',
    reviewRequired: task.reviewRequired,
    docsRequired: task.docsRequired,
  };
}

/** 저장할 때 바뀐 항목만 보낸다. 같은 업무의 다른 항목을 남이 고친 것을 덮어쓰지 않기 위해서다. */
export function changesOf(task: TaskDetail, draft: Draft): TaskChanges {
  const before = draftOf(task);
  const changes: TaskChanges = {};
  if (draft.title.trim() !== before.title) changes.title = draft.title.trim();
  if (draft.goal !== before.goal) changes.goal = draft.goal;
  if (draft.criteria !== before.criteria) changes.criteria = draft.criteria;
  if (draft.ownerId !== before.ownerId) changes.ownerId = draft.ownerId === '' ? null : draft.ownerId;
  if (draft.priority !== before.priority) changes.priority = draft.priority;
  if (draft.start !== before.start) changes.start = draft.start === '' ? null : draft.start;
  if (draft.due !== before.due) changes.due = draft.due === '' ? null : draft.due;
  if (draft.reviewRequired !== before.reviewRequired) changes.reviewRequired = draft.reviewRequired;
  if (draft.docsRequired !== before.docsRequired) changes.docsRequired = draft.docsRequired;
  return changes;
}

/** 화면이 두 단으로 나뉠 만큼 넓은지. 넓으면 세부 정보 칸을 늘 펼쳐 둔다. */
function useWide(): boolean {
  const query = '(min-width: 1081px)';
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return wide;
}

/** 업무 상세: 내용, 세부 정보, 상태 이동, 하위 업무, 취소와 다시 열기. */
export function Task({ project, taskId }: { project: ProjectDetail; taskId: string }) {
  const { t, date, errorText } = useI18n();
  const toast = useToast();
  const actionText = useActionText();
  const { result, reload } = useLoad(() => api.task(taskId), taskId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [reasonFor, setReasonFor] = useState<'cancel' | 'reopen' | 'hold' | null>(null);
  const [requestNote, setRequestNote] = useState('');
  const { ask, dialog } = useConfirm();
  const noteId = useId();
  const formId = useId();
  const wide = useWide();
  const [sideOpen, setSideOpen] = useState(false);
  const tabId = useId();
  // 고르지 않았으면 기본 탭을 쓴다. 다른 업무로 넘어가면 다시 기본으로 돌아간다.
  const [tab, setTab] = useState<TabKey | null>(null);
  // 평소에는 읽는 화면이고, 고칠 때만 입력란으로 바꾼다.
  const [editing, setEditing] = useState(false);
  const [editingResult, setEditingResult] = useState(false);
  useEffect(() => {
    setTab(null);
    setEditing(false);
    setEditingResult(false);
  }, [taskId]);
  const ids = { title: useId(), goal: useId(), criteria: useId(), result: useId(), owner: useId(), priority: useId(), start: useId(), due: useId() };
  const today = useMemo(() => todayIn(project.timeZone), [project.timeZone]);

  const task = result.state === 'ready' ? result.data : null;
  // 서버에서 새로 읽을 때마다 입력란을 그 내용으로 맞춘다.
  const loaded = task === null ? '' : `${task.id}:${task.version}`;
  useEffect(() => {
    if (task !== null) setDraft(draftOf(task));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 버전이 바뀔 때만 다시 맞춘다
  }, [loaded]);

  const back = (
    <p className="backlink">
      <a href={`/projects/${project.id}`} onClick={onLinkClick}>
        <ChevronLeft className="ic" aria-hidden="true" />
        {t('task.back')}
      </a>
    </p>
  );
  if (task === null || draft === null) {
    return (
      <>
        {back}
        {result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />}
      </>
    );
  }

  const open = task.status !== 'done' && task.status !== 'canceled';
  const editable = task.canEdit && open;
  // 고칠 수 없는 팀원은 같은 입력란에 바꿀 내용을 적어 수정을 요청한다.
  const requesting = !editable && task.canRequest && project.state === 'active';
  // 길어지는 내용은 탭으로 나눈다. 내가 처리할 수정 요청이 있으면 그 탭을 먼저 보여 준다.
  const openRequests = task.changeRequests.filter((item) => item.state === 'open').length;
  const tabs: Array<{ key: TabKey; label: string; count: number; alert?: boolean }> = [
    { key: 'detail', label: t('task.section.detail'), count: 0 },
    // 작업 결과는 따로 탭으로 둔다. 리뷰하는 사람이 내용과 섞이지 않게 결과만 본다.
    { key: 'result', label: t('task.field.result'), count: 0 },
    ...(task.parentId === null ? [{ key: 'sub' as const, label: t('task.subtasks.title'), count: task.subtasks.total }] : []),
    { key: 'links', label: t('task.links.title'), count: task.predecessors.length + task.successors.length },
    { key: 'requests', label: t('requests.title'), count: openRequests, alert: true },
    { key: 'history', label: t('history.title'), count: task.history.length },
  ];
  const waitingOn = task.predecessors.filter((item) => item.status !== 'done').length;
  // 내가 처리할 수정 요청이 있으면 그 탭을, 리뷰 단계의 업무는 작업 결과 탭을 먼저 보여 준다.
  const preferred: TabKey = task.changeRequests.some((item) => item.canDecide) ? 'requests' : task.status === 'review' ? 'result' : 'detail';
  const active = tab !== null && tabs.some((item) => item.key === tab) ? tab : preferred;

  async function remove() {
    const ok = await ask({ title: t('task.delete.title'), body: t('task.delete.body'), action: t('task.delete'), danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteTask(task!);
      toast(t('task.deleted', { title: task!.title }));
      navigate(`/projects/${project.id}`);
    } catch (error) {
      toast(errorText(error));
      setBusy(false);
      await reload();
    }
  }
  // 판단 단계는 고칠 수 없는 사람도 넘길 수 있어, 동작은 고치기와 따로 판단한다.
  const actions = project.state === 'active' ? actionsOf(task) : [];
  // 마지막 단계인데 하위 업무가 남아 완료할 수 없으면, 버튼을 빼는 대신 이유를 알려 준다.
  const waitsForSubtasks = project.state === 'active' && task.canAdvance && task.stepPosition === task.steps.length && task.subtasks.open > 0;
  // 책임자는 구성원 가운데서 고른다.
  const owners = project.members;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => (current === null ? current : { ...current, [key]: value }));

  /** 요청 한 건을 보내고 화면을 새로 읽는다. 그사이 바뀌었거나 거절되면 이유를 알리고 최신 내용을 보여 준다. */
  async function send(run: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    let ok = true;
    try {
      await run();
      toast(done);
    } catch (error) {
      ok = false;
      toast(errorText(error));
      // 결과가 없어 리뷰로 넘기지 못했으면 바로 결과를 적을 수 있게 내용 탭의 입력란을 연다.
      if (error instanceof ApiError && error.message === 'task.result_required') {
        setTab('result');
        setEditingResult(true);
      }
    } finally {
      setBusy(false);
    }
    await reload();
    return ok;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const changes = changesOf(task!, draft!);
    if (Object.keys(changes).length === 0) {
      toast(t('task.unchanged'));
      return;
    }
    // 고칠 수 없는 업무는 바꾼 내용을 수정 요청으로 올린다. 승인돼야 반영된다.
    if (requesting) {
      const { reviewRequired: _review, docsRequired: _docs, ...requested } = changes;
      await send(() => api.requestChange(task!.id, requested, requestNote.trim()), t('requests.sent'));
      setRequestNote('');
      setEditing(false);
      // 보낸 요청이 어떻게 처리되는지 볼 수 있게 수정 요청 탭으로 옮긴다.
      setTab('requests');
      return;
    }
    if (await send(() => api.updateTask(task!, changes), t('task.saved'))) setEditing(false);
  }

  return (
    <>
      {back}
      <div className="taskhead">
        <h2 className="taskhead__title">{task.title}</h2>
        <span className={`tag ${task.status === 'done' ? 'tag--ok' : task.status === 'canceled' ? 'tag--line' : ''}`}>{t(`status.${task.status}` as MessageKey)}</span>
        {actions.length > 0 ? (
          <div className="taskhead__actions" role="group" aria-label={t('task.status.label')}>
            {actions.map((action, index) => (
              <button
                key={action.kind}
                className={index === 0 && action.kind !== 'unstart' ? 'btn btn--primary' : 'btn'}
                type="button"
                disabled={busy}
                onClick={() =>
                  void send(
                    // 시작할 때는 저장하지 않은 입력도 함께 보낸다. 책임자를 고르고 바로 시작하는 경우가 많다.
                    () => api.updateTask(task, action.kind === 'start' ? { ...changesOf(task, draft), ...changeOf(action) } : changeOf(action)),
                    actionText.done(action, task.title),
                  )
                }
              >
                {actionText.label(action)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <p className="taskmeta">
        {task.createdBy === null ? null : t('task.meta', { name: task.createdBy.displayName, date: date(task.createdAt) })}
        {task.parent === null ? null : (
          <>
            {', '}
            {t('task.parent')}:{' '}
            <a href={`/projects/${project.id}/tasks/${task.parent.id}`} onClick={onLinkClick}>
              {task.parent.title}
            </a>
          </>
        )}
      </p>
      {/* 무엇 때문에 멈춰 있는지. 누르면 그 탭이 열린다. 책임자, 마감, 우선순위는 세부 정보 칸 한 곳에만 둔다. */}
      {openRequests + waitingOn + task.subtasks.open === 0 ? null : (
        <p className="taskwait">
          <span className="taskwait__label">{t('task.facts.waiting')}</span>
          {openRequests === 0 ? null : (
            <button className="tag tag--turn" type="button" onClick={() => setTab('requests')}>
              {t('requests.open', { count: openRequests })}
            </button>
          )}
          {waitingOn === 0 ? null : (
            <button className="tag" type="button" onClick={() => setTab('links')}>
              {t('task.links.waiting', { count: waitingOn })}
            </button>
          )}
          {task.subtasks.open === 0 ? null : (
            <button className="tag" type="button" onClick={() => setTab('sub')}>
              {t('task.subtasks.count', { done: task.subtasks.total - task.subtasks.open, total: task.subtasks.total })}
            </button>
          )}
        </p>
      )}
      {task.statusReason === null || open ? null : (
        <p className="infonote" role="note">
          {t('task.statusReason', { reason: task.statusReason })}
        </p>
      )}
      {task.canEdit || !open ? null : (
        <p className="infonote" role="note">
          {t(requesting ? 'requests.hint' : 'task.readonly')}
        </p>
      )}
      {task.hold === null ? null : (
        <p className="infonote infonote--stop" role="note">
          {t('task.hold.note', { name: task.hold.by ?? '', reason: task.hold.reason })}
        </p>
      )}
      {waitsForSubtasks ? (
        <p className="infonote" role="note">
          {t('reason.task.subtasks_open')}
        </p>
      ) : null}

      <div className="tasklayout">
        <div className="tasklayout__main">
      <section className="panel flow" aria-labelledby="task-flow-title">
        <header className="panel__head">
          <h3 id="task-flow-title">{t('flow.title')}</h3>
          <p className="flow__legend" aria-hidden="true">
            <span>
              <i className="lg-step" />
              {t('flow.legend.step')}
            </span>
            <span>
              <i className="lg-gate" />
              {t('flow.legend.gate')}
            </span>
            <span>
              <i className="lg-back" />
              {t('flow.legend.back')}
            </span>
          </p>
        </header>
        <Flow task={task} />
      </section>


      <div className="tabs" role="tablist" aria-label={t('task.tabs.label')}>
        {tabs.map((item) => (
          <button
            key={item.key}
            id={`${tabId}-${item.key}`}
            className="tabs__tab"
            type="button"
            role="tab"
            aria-selected={active === item.key}
            aria-controls={`${tabId}-${item.key}-panel`}
            tabIndex={active === item.key ? 0 : -1}
            onClick={() => setTab(item.key)}
            onKeyDown={(event) => {
              // 좌우 화살표로 탭을 옮긴다.
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              event.preventDefault();
              const at = tabs.findIndex((other) => other.key === active);
              const to = tabs[(at + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
              setTab(to.key);
              document.getElementById(`${tabId}-${to.key}`)?.focus();
            }}
          >
            {item.label}
            {item.count === 0 ? null : <span className={item.alert ? 'tabs__count is-alert' : 'tabs__count'}>{item.count}</span>}
          </button>
        ))}
      </div>

      <div id={`${tabId}-detail-panel`} role="tabpanel" aria-labelledby={`${tabId}-detail`} hidden={active !== 'detail'}>
      <form id={formId} onSubmit={(event) => void save(event)} noValidate>
        <fieldset className="plain" disabled={!(editable || requesting) || busy}>
          <section className="panel formpanel" aria-labelledby="task-detail-title">
            <header className="panel__head">
              <h3 id="task-detail-title">{t('task.section.detail')}</h3>
              {/* 평소에는 읽는 화면이다. 고칠 때만 입력란으로 바꾼다. */}
              {editing || !(editable || requesting) ? null : (
                <button className="btn btn--xs panel__action" type="button" onClick={() => setEditing(true)}>
                  {t(requesting ? 'requests.start' : 'task.edit')}
                </button>
              )}
            </header>
            {editing ? (
              <div className="panel__body form">
                <div className="frow">
                  <label className="frow__label" htmlFor={ids.title}>
                    {t('task.field.title')}
                  </label>
                  <div className="frow__ctl">
                    <input id={ids.title} className="inp inp--wide" value={draft.title} maxLength={200} autoComplete="off" onChange={(event) => set('title', event.target.value)} />
                  </div>
                </div>
                {(['goal', 'criteria'] as const).map((field) => (
                  <div className="frow" key={field}>
                    <label className="frow__label" htmlFor={ids[field]}>
                      {t(`task.field.${field}`)}
                    </label>
                    <div className="frow__ctl field">
                      {/* 입력란은 글 길이에 맞춰 늘어난다. 안에서 따로 스크롤하지 않는다. */}
                      <textarea
                        id={ids[field]}
                        rows={Math.min(40, Math.max(4, draft[field].split('\n').length + 1))}
                        value={draft[field]}
                        maxLength={10000}
                        onChange={(event) => set(field, event.target.value)}
                      />
                      <small>{t(`task.field.${field}.hint`)}</small>
                    </div>
                  </div>
                ))}
                <p className="form__actions">
                  <button className="btn" type="button" onClick={() => { setDraft(draftOf(task)); setEditing(false); }}>
                    {t('confirm.cancel')}
                  </button>
                  {requesting ? null : (
                    <button className="btn btn--primary" type="submit">
                      {t('task.save')}
                    </button>
                  )}
                </p>
              </div>
            ) : (
              <div className="panel__body readout">
                {(['goal', 'criteria'] as const).map((field) => (
                  <section key={field} className={`readout__part readout__part--${field}`} aria-labelledby={`${ids[field]}-read`}>
                    <h4 id={`${ids[field]}-read`}>{t(`task.field.${field}`)}</h4>
                    <Prose text={task[field]} empty={t(`task.field.${field}.empty`)} />
                  </section>
                ))}
              </div>
            )}
          </section>

        </fieldset>
      </form>
      </div>

      <div id={`${tabId}-sub-panel`} role="tabpanel" aria-labelledby={`${tabId}-sub`} hidden={active !== 'sub'}>
      {task.parentId === null ? (
        <section className="panel" aria-labelledby="task-sub-title">
          <header className="panel__head">
            <h3 id="task-sub-title">{t('task.subtasks.title')}</h3>
            {task.children.length === 0 ? null : (
              <span className="panel__note">
                {task.subtasks.total - task.subtasks.open}/{task.subtasks.total}
              </span>
            )}
          </header>
          {task.children.length === 0 ? (
            <div className="panel__body emptynote">
              <p>{t('task.subtasks.empty')}</p>
            </div>
          ) : (
            <ul className="rows">
              {task.children.map((child) => (
                <li key={child.id}>
                  <a href={`/projects/${project.id}/tasks/${child.id}`} onClick={onLinkClick}>
                    <span className="rows__main">
                      <strong>{child.title}</strong>
                      <small>{t(`status.${child.status}` as MessageKey)}</small>
                    </span>
                    <Owner task={child} />
                    <span className="count">
                      <Due task={child} today={today} />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {editable ? (
            <div className="panel__body panel__body--add">
              <QuickAdd projectId={project.id} parentId={task.id} onAdded={() => void reload()} />
            </div>
          ) : null}
        </section>
      ) : null}

      </div>

      <div id={`${tabId}-links-panel`} role="tabpanel" aria-labelledby={`${tabId}-links`} hidden={active !== 'links'}>
      <Links
        task={task}
        editable={editable}
        busy={busy}
        onLink={(predecessorId) => void send(() => api.linkTask(task, predecessorId), t('task.links.added'))}
        onUnlink={(predecessor) => void send(() => api.unlinkTask(task, predecessor.id), t('task.links.removed', { title: predecessor.title }))}
      />

      </div>

      <div id={`${tabId}-requests-panel`} role="tabpanel" aria-labelledby={`${tabId}-requests`} hidden={active !== 'requests'}>
      <ChangeRequests
        task={task}
        busy={busy}
        onDecide={(request, approve, note) => {
          // 처리한 결과를 그 자리에서 볼 수 있게 이 탭에 머문다.
          setTab('requests');
          void send(() => api.decideChange(request.id, approve, note), t(approve ? 'requests.approved' : 'requests.rejected'));
        }}
        onCancel={(request) => void send(() => api.cancelChange(request.id), t('requests.canceled'))}
      />

      </div>

      <div id={`${tabId}-result-panel`} role="tabpanel" aria-labelledby={`${tabId}-result`} hidden={active !== 'result'}>
        <section className="panel formpanel" aria-labelledby="task-result-title">
          <header className="panel__head">
            <h3 id="task-result-title">{t('task.field.result')}</h3>
            {editingResult || !editable ? null : (
              <button className="btn btn--xs panel__action" type="button" onClick={() => setEditingResult(true)}>
                {t(task.result.trim() === '' ? 'task.result.write' : 'task.edit')}
              </button>
            )}
          </header>
          {editingResult ? (
            <form
              className="panel__body form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.result === task.result) {
                  setEditingResult(false);
                  return;
                }
                void send(() => api.updateTask(task, { result: draft.result }), t('task.saved')).then((ok) => (ok ? setEditingResult(false) : undefined));
              }}
            >
              <div className="field">
                <label className="sr" htmlFor={ids.result}>
                  {t('task.field.result')}
                </label>
                {/* 입력란은 글 길이에 맞춰 늘어난다. 줄과 칸을 맞춰 적기 쉽게 글자 폭이 같은 글꼴을 쓴다. */}
                <textarea
                  id={ids.result}
                  className="is-data"
                  rows={Math.min(40, Math.max(8, draft.result.split('\n').length + 1))}
                  value={draft.result}
                  maxLength={20000}
                  disabled={busy}
                  onChange={(event) => set('result', event.target.value)}
                />
                <small>{t('task.field.result.hint')}</small>
              </div>
              <p className="form__actions">
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    set('result', task.result);
                    setEditingResult(false);
                  }}
                >
                  {t('confirm.cancel')}
                </button>
                <button className="btn btn--primary" type="submit" disabled={busy}>
                  {t('task.save')}
                </button>
              </p>
            </form>
          ) : (
            <div className="panel__body">
              <Prose text={task.result} empty={t('task.field.result.empty')} />
            </div>
          )}
          <Shots
            task={task}
            busy={busy}
            onAdd={(files) =>
              void send(async () => {
                // 한 장씩 차례로 올린다. 하나가 거절되면 거기서 멈추고 이유를 알린다.
                for (const file of files) await api.addFile(task.id, file);
              }, t('shots.added', { count: files.length }))
            }
            onRemove={(file) => void send(() => api.removeFile(file.id), t('shots.removed', { name: file.name }))}
            onReject={(reason) => toast(t(reason === 'type' ? 'reason.file.type_not_allowed' : 'reason.file.too_large'))}
          />
        </section>
      </div>

      <div id={`${tabId}-history-panel`} role="tabpanel" aria-labelledby={`${tabId}-history`} hidden={active !== 'history'}>
      <History history={task.history} />
      </div>
        </div>

        <aside className="tasklayout__side" aria-label={t('task.side.label')}>
        {/* 넓은 화면에서는 늘 펼쳐 두고, 좁은 화면에서는 값 한 줄만 보여 주다가 누르면 입력란을 펼친다. 같은 값을 두 번 보여 주지 않는다. */}
        <details className="sidefold" open={wide || sideOpen} onToggle={(event) => (wide ? undefined : setSideOpen(event.currentTarget.open))}>
          <summary className="sidefold__summary">
            <span className="sidefold__title">{t('task.section.plan')}</span>
            <span className="sidefold__facts">
              <span>{task.owner?.displayName ?? t('task.owner.none')}</span>
              <span className={open && daysLate(task.due, today) > 0 ? 'is-late' : undefined}>{task.due === null ? t('task.due.none') : t('task.due.on', { date: date(task.due) })}</span>
              <span>{t(`priority.${task.priority}` as MessageKey)}</span>
            </span>
          </summary>
        <fieldset className="plain" disabled={!(editable || requesting) || busy}>
          <section className="panel formpanel" aria-labelledby="task-plan-title">
            <header className="panel__head">
              <h3 id="task-plan-title">{t('task.section.plan')}</h3>
            </header>
            <div className="panel__body form form--cols">
              <div className="frow">
                <label className="frow__label" htmlFor={ids.owner}>
                  {t('task.field.owner')}
                </label>
                <div className="frow__ctl">
                  <select id={ids.owner} className="inp" value={draft.ownerId} onChange={(event) => set('ownerId', event.target.value)}>
                    <option value="">{t('task.owner.none')}</option>
                    {owners.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.displayName}
                      </option>
                    ))}
                    {/* 프로젝트를 떠난 사람이 책임자로 남아 있으면 그 이름도 보여 준다. */}
                    {task.owner !== null && !owners.some((member) => member.id === task.owner!.id) ? <option value={task.owner.id}>{task.owner.displayName}</option> : null}
                  </select>
                </div>
              </div>
              <div className="frow">
                <label className="frow__label" htmlFor={ids.priority}>
                  {t('task.field.priority')}
                </label>
                <div className="frow__ctl">
                  <select id={ids.priority} className="inp" value={draft.priority} onChange={(event) => set('priority', event.target.value as Priority)}>
                    {PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>
                        {t(`priority.${priority}` as MessageKey)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="frow">
                <label className="frow__label" htmlFor={ids.start}>
                  {t('task.field.start')}
                </label>
                <div className="frow__ctl">
                  <input id={ids.start} className="inp" type="date" value={draft.start} max={draft.due === '' ? undefined : draft.due} onChange={(event) => set('start', event.target.value)} />
                </div>
              </div>
              <div className="frow">
                <label className="frow__label" htmlFor={ids.due}>
                  {t('task.field.due')}
                </label>
                <div className="frow__ctl">
                  <input id={ids.due} className="inp" type="date" value={draft.due} min={draft.start === '' ? undefined : draft.start} onChange={(event) => set('due', event.target.value)} />
                </div>
              </div>
              <label className="chk">
                <input type="checkbox" checked={draft.reviewRequired} disabled={requesting} onChange={(event) => set('reviewRequired', event.target.checked)} />
                <span>
                  {t('task.field.review')}
                  <small>{t('task.field.review.hint')}</small>
                </span>
              </label>
              <label className="chk">
                <input type="checkbox" checked={draft.docsRequired} disabled={requesting} onChange={(event) => set('docsRequired', event.target.checked)} />
                <span>
                  {t('task.field.docs')}
                  <small>{t('task.field.docs.hint')}</small>
                </span>
              </label>
            </div>
          </section>

          {editable ? (
            <p className="form__actions form__actions--page">
              <button className="btn btn--primary" type="submit" form={formId}>
                {t('task.save')}
              </button>
            </p>
          ) : null}
          {requesting ? (
            <div className="requestbar">
              <label htmlFor={noteId}>{t('requests.note.own')}</label>
              <textarea id={noteId} className="inp requests__input" form={formId} rows={3} value={requestNote} maxLength={2000} placeholder={t('requests.note.own.placeholder')} onChange={(event) => setRequestNote(event.target.value)} />
              <button className="btn btn--primary" type="submit" form={formId}>
                {t('requests.send')}
              </button>
            </div>
          ) : null}
        </fieldset>
      {task.canManage ? (
        <p className="leave">
          {open && task.hold === null ? (
            <button className="btn" type="button" disabled={busy} onClick={() => setReasonFor('hold')}>
              {t('task.hold')}
            </button>
          ) : null}
          {open && task.hold !== null ? (
            <button className="btn" type="button" disabled={busy} onClick={() => void send(() => api.unholdTask(task), t('task.unheld'))}>
              {t('task.unhold')}
            </button>
          ) : null}
          <button className="btn btn--quiet btn--stop" type="button" disabled={busy} onClick={() => void remove()}>
            {t('task.delete')}
          </button>
          {open ? (
            <button className="btn btn--quiet btn--stop" type="button" disabled={busy} onClick={() => setReasonFor('cancel')}>
              {t('task.cancel')}
            </button>
          ) : (
            <button className="btn" type="button" disabled={busy} onClick={() => setReasonFor('reopen')}>
              {t('task.reopen')}
            </button>
          )}
        </p>
      ) : null}

        </details>
        </aside>
      </div>

      {reasonFor === null ? null : (
        <ReasonDialog
          kind={reasonFor}
          onClose={() => setReasonFor(null)}
          onSubmit={(reason) => {
            const kind = reasonFor;
            setReasonFor(null);
            if (kind === 'hold') void send(() => api.holdTask(task, reason), t('task.held'));
            else void send(() => (kind === 'cancel' ? api.cancelTask(task, reason) : api.reopenTask(task, reason)), t(kind === 'cancel' ? 'task.canceled' : 'task.reopened'));
          }}
        />
      )}
      {dialog}
    </>
  );
}

/** 취소하거나 다시 열거나 보류할 때 사유를 받는다. */
function ReasonDialog({ kind, onClose, onSubmit }: { kind: 'cancel' | 'reopen' | 'hold'; onClose(): void; onSubmit(reason: string): void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const inputId = useId();
  const errorId = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (ref.current !== null && !ref.current.open) ref.current.showModal();
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reason.trim() === '') {
      setMissing(true);
      return;
    }
    onSubmit(reason.trim());
  }

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="reason-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <form onSubmit={submit} noValidate>
        <h2 id="reason-title">{t(`task.${kind}.title`)}</h2>
        <p>{t(`task.${kind}.body`)}</p>
        <div className="field dialog__field">
          <label htmlFor={inputId}>{t('task.reason')}</label>
          <textarea
            id={inputId}
            rows={3}
            value={reason}
            maxLength={2000}
            autoFocus
            aria-invalid={missing}
            aria-describedby={missing ? errorId : undefined}
            onChange={(event) => {
              setReason(event.target.value);
              setMissing(false);
            }}
          />
          {missing ? (
            <p className="formerror" id={errorId} role="alert">
              {t('task.reason.required')}
            </p>
          ) : null}
        </div>
        <div className="dialog__actions">
          <button className="btn" type="button" onClick={onClose}>
            {t('confirm.cancel')}
          </button>
          <button className={kind === 'cancel' ? 'btn btn--danger' : 'btn btn--primary'} type="submit">
            {t(`task.${kind}`)}
          </button>
        </div>
      </form>
    </dialog>
  );
}
