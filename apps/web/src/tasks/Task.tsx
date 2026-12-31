import { MockRun } from '../MockRuns.js';
import { ChevronLeft, Ellipsis } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { LoadState, useConfirm, useToast } from '../feedback.js';
import { api, ApiError, type Priority, type ProjectDetail, type TaskChanges, type TaskDetail } from '../lib/api.js';
import { WORK_REFRESH_MS } from '../lib/activity.js';
import { decisionsChanged, useNoticeRefresh } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import { shapeOf, usePersonName } from '../lib/people.js';
import { useKeptLoad, useLoad } from '../lib/load.js';
import type { MessageKey } from '../lib/messages.js';
import { useRevisit } from '../lib/revisit.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { ActionBar } from '../ui/ActionBar.js';
import { Who } from '../ui/Avatar.js';
import { Button } from '../ui/Button.js';
import { Checkbox } from '../ui/Checkbox.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { FlowLegend } from '../ui/Flow.js';
import { Fold } from '../ui/Fold.js';
import { IconButton } from '../ui/IconButton.js';
import { Input, Select, Textarea } from '../ui/Input.js';
import { EmptyNote, Note } from '../ui/Note.js';
import { PageFacts, PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Part } from '../ui/Part.js';
import { PriorityLabel } from '../ui/PriorityDot.js';
import { Row, Rows } from '../ui/Rows.js';
import { useNarrow } from '../ui/screen.js';
import { Sheet } from '../ui/Sheet.js';
import { type TabItem, Tabs } from '../ui/Tabs.js';
import { Tag, type TagTone } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { TextLink } from '../ui/TextLink.js';
import { AgentWorkLog, AgentWorkNow } from './AgentWork.js';
import { AgentDecisions, TaskDecisions } from './Decisions.js';
import { ChangeRequests, History } from './History.js';
import { Links } from './Links.js';
import { actionsOf, daysLate, todayIn } from './rules.js';
import { Prose } from './Prose.js';
import { PullRequests } from './PullRequests.js';
import { Shots } from './Shots.js';
import { FlowEditor } from './FlowEditor.js';
import { Flow, useActionText, useStepName } from './steps.js';
import { changeOf, Due, QuickAdd } from './Tasks.js';

const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low'];
/** 상태 칩의 색. 리뷰 중은 사람이 볼 차례, 완료는 통과다. */
const STATUS_TONE: Partial<Record<TaskDetail['status'], TagTone>> = { review: 'turn', done: 'ok', canceled: 'line' };
/** 화면의 묶음 사이 간격. 좁은 화면에서는 한 단, 넓은 화면에서는 내용과 세부 정보의 두 단이다. 화면 틀의 높이를 채워, 좁은 화면의 동작 줄이 맨 아래에 놓인다. */
const stackClass = 'flex min-w-0 flex-1 flex-col gap-4';
type TabKey = 'detail' | 'result' | 'sub' | 'links' | 'requests' | 'history';
/** 좁은 화면(모바일)의 탭. 하위 업무와 선행과 후속을 관련 업무로, 수정 요청과 수정 이력을 요청과 이력으로 묶는다. */
type NarrowKey = 'detail' | 'result' | 'related' | 'log';
const NARROW_OF: Record<TabKey, NarrowKey> = { detail: 'detail', result: 'result', sub: 'related', links: 'related', requests: 'log', history: 'log' };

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

function CurrentReviewer({ task, members, busy, save }: {
  task: TaskDetail;
  members: ProjectDetail['members'];
  busy: boolean;
  save: (reviewerId: string | null) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const personName = usePersonName();
  const field = useId();
  const [selection, setSelection] = useState<string | null>(null);
  const current = task.reviewer?.id ?? '';
  const options = task.currentReviewerOptions;
  if (!current && !options?.length) return null;
  const title = t(current ? 'task.reviewer.change' : 'task.reviewer.assign');
  return (
    <div className="flex flex-wrap items-center gap-2">
      {task.reviewer ? (
        <>
          <Text size="sm">{t('task.reviewer')}</Text>
          <Who name={task.reviewer.displayName} kind={shapeOf(task.reviewer.kind)} none="" />
        </>
      ) : null}
      {options ? (
        <Button size="sm" aria-haspopup="dialog" disabled={busy} onClick={() => setSelection(current)}>{title}</Button>
      ) : null}
      {options && selection !== null ? (
        <Dialog open title={title} onClose={() => setSelection(null)} actions={
          <>
            <Button disabled={busy} onClick={() => setSelection(null)}>{t('confirm.cancel')}</Button>
            <Button variant="primary" disabled={busy || selection === current}
              onClick={() => { setSelection(null); void save(selection || null); }}>
              {t(selection ? 'task.save' : 'task.reviewer.clear')}
            </Button>
          </>
        }>
          <Field label={t('task.reviewer')} htmlFor={field} hint={t('task.reviewer.hint')}>
            <Select id={field} value={selection} onChange={(event) => setSelection(event.target.value)}>
              <option value="">{t('task.reviewer.none')}</option>
              {task.reviewer && !options.includes(current) ? (
                <option value={current} disabled>{personName(task.reviewer.displayName, task.reviewer.kind)}</option>
              ) : null}
              {members.filter((member) => options.includes(member.id)).map((member) => (
                <option key={member.id} value={member.id}>{personName(member.displayName, member.kind)}</option>
              ))}
            </Select>
          </Field>
        </Dialog>
      ) : null}
    </div>
  );
}

/** 업무 상세: 내용, 세부 정보, 상태 이동, 하위 업무, 취소와 다시 열기. */
export function Task({ project, taskId }: { project: ProjectDetail; taskId: string }) {
  const { t, date, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const actionText = useActionText();
  const stepName = useStepName();
  // 좁은 화면(모바일)에서는 같은 내용을 다른 구성으로 그린다. 고른 탭과 고치던 값은 폭이 바뀌어도 그대로다.
  const narrow = useNarrow();
  // 좁은 화면에서 세부 정보와 덜 쓰는 동작을 담은 창이 떠 있는지.
  const [more, setMore] = useState(false);
  const { result, reload: reloadTask } = useLoad(() => api.task(taskId), taskId);
  // AI의 작업 상태는 업무와 따로 읽는다. 탭을 다시 볼 때와 보이는 동안 5분마다 이것만 다시 읽어 적던 글을 건드리지 않고, 읽지 못해도 업무는 그대로 보인다.
  const { data: work, reload: reloadWork } = useKeptLoad(() => api.taskAgentWork(taskId), taskId);
  useRevisit(() => void reloadWork(), WORK_REFRESH_MS);
  const reload = async () => {
    await Promise.all([reloadTask(), reloadWork()]);
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [reasonFor, setReasonFor] = useState<'cancel' | 'reopen' | 'hold' | null>(null);
  const [requestNote, setRequestNote] = useState('');
  const { ask, dialog } = useConfirm();
  const reviewerField = useId();
  const [choice, setChoice] = useState<{ task: string; version: number; id: string } | null>(null);
  const noteId = useId();
  const formId = useId();
  const tabId = useId();
  // 고르지 않았으면 기본 탭을 쓴다. 다른 업무로 넘어가면 다시 기본으로 돌아간다.
  const [tab, setTab] = useState<TabKey | null>(null);
  // 평소에는 읽는 화면이고, 고칠 때만 입력란으로 바꾼다.
  const [editing, setEditing] = useState(false);
  const [inspectionRefresh, setInspectionRefresh] = useState(0);
  const [editingResult, setEditingResult] = useState(false);
  const [editingFlow, setEditingFlow] = useState(false);
  useNoticeRefresh(reloadTask, editing || editingResult || editingFlow);
  useEffect(() => {
    setTab(null);
    setEditingFlow(false);
    setEditing(false);
    setEditingResult(false);
    setMore(false);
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
    // 좁은 화면에서는 단추의 안쪽 여백만큼 당겨 글자의 시작을 제목과 맞춘다.
    <div className="-ml-2 sm:ml-0">
      <Button variant="quiet" size="sm" href={`/projects/${project.id}`} onClick={onLinkClick}>
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t('task.back')}
      </Button>
    </div>
  );
  if (task === null || draft === null) {
    return (
      <div className={stackClass}>
        {back}
        {result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />}
      </div>
    );
  }

  const open = task.status !== 'done' && task.status !== 'canceled';
  const editable = task.canEdit && open;
  const editFlow = editable && (task.flowLocked ?? task.stepPosition ?? 0) < task.steps.length ? (
    <Button size="sm" disabled={busy || editing || editingResult} aria-haspopup="dialog" onClick={() => setEditingFlow(true)}>{t('flow.edit')}</Button>
  ) : null;
  // 고칠 수 없는 팀원은 같은 입력란에 바꿀 내용을 적어 수정을 요청한다.
  const requesting = !editable && task.canRequest && project.state === 'active';
  // 길어지는 내용은 탭으로 나눈다. 내가 처리할 수정 요청이 있으면 그 탭을 먼저 보여 준다.
  const openRequests = task.changeRequests.filter((item) => item.state === 'open').length;
  const tabs: Array<TabItem<TabKey>> = [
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
    setMore(false);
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
  // 결정 요청의 답을 기다려 다음으로 넘길 수 없을 때도 같다.
  const next = task.stepPosition === null ? undefined : task.steps[task.stepPosition];
  const waitsForDecision = open && task.decisionPending && task.stepPosition !== null && (next === undefined || next.shape === 'gate');
  const openDecisions = task.decisions.filter((item) => item.state === 'open' || item.state === 'clarify').length;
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
      if (error instanceof ApiError && error.message.startsWith('inspection.')) {
        if (error.message !== 'inspection.invalid') setInspectionRefresh((n) => n + 1);
        setTab('result');
        setMore(false);
      }
      if (error instanceof ApiError && error.message === 'task.result_required') {
        setTab('result');
        setEditingResult(true);
      }
    } finally {
      setBusy(false);
    }
    // 단계를 넘기거나 수정 요청을 처리하면 위쪽 줄의 내 결정함 개수가 달라진다.
    decisionsChanged();
    await reload();
    return ok;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    // 좁은 화면에서는 저장 단추가 세부 정보 창 안에 있다. 결과를 알리는 글이 창에 가리지 않게 창을 닫는다.
    setMore(false);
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

  const locked = !(editable || requesting) || busy;
  // 수정 요청의 이유와 보내기 단추. 한 번에 한 곳에만 둔다: 내용을 고치는 중이면 내용 아래, 아니면 세부 정보 칸.
  const requestNoteField = (
    <Field label={t('requests.note.own')} htmlFor={noteId}>
      <Textarea id={noteId} form={formId} value={requestNote} maxLength={2000} placeholder={t('requests.note.own.placeholder')} disabled={busy} onChange={(event) => setRequestNote(event.target.value)} />
    </Field>
  );
  const requestSendButton = (
    <Button type="submit" form={formId} disabled={busy}>
      {t('requests.send')}
    </Button>
  );
  const late = open && daysLate(task.due, today) > 0;
  const subtasksDone = task.subtasks.total - task.subtasks.open;

  // 좁은 화면의 탭 넷. 넓은 화면에서 고른 탭은 그것을 담은 탭으로 옮겨 보인다.
  const narrowTabs: Array<TabItem<NarrowKey>> = [
    { key: 'detail', label: t('task.section.detail') },
    { key: 'result', label: t('task.field.result') },
    { key: 'related', label: t('task.tabs.related'), count: (task.parentId === null ? task.subtasks.total : 0) + task.predecessors.length + task.successors.length },
    { key: 'log', label: t('task.tabs.log'), count: openRequests, alert: true },
  ];
  const narrowActive = NARROW_OF[active];
  const pickNarrow = (key: NarrowKey) => setTab(key === 'related' ? (task.parentId === null ? 'sub' : 'links') : key === 'log' ? 'requests' : key);

  // 상태를 옮기는 단추. 넓은 화면에서는 제목 줄 오른쪽에, 좁은 화면에서는 화면 아래에 붙은 줄에 둔다.
  const reviewerId = choice?.task === task.id && choice.version === task.version ? choice.id : '';
  const eligible = new Set(task.reviewerOptions);
  const reviewers = owners.filter((member) => eligible.has(member.id));
  const reviewerSelect = reviewers.length > 0 && actions.some((action) => action.kind === 'next') ? (
    <div className="flex min-w-0 items-center gap-2">
      <label className="shrink-0" htmlFor={reviewerField}>
        <Text strong>{t(task.reviewer ? 'task.reviewer.next' : 'task.reviewer')}</Text>
      </label>
      <div className="min-w-0 flex-1 sm:max-w-search sm:flex-none">
        <Select id={reviewerField} value={reviewerId} disabled={busy}
          onChange={(event) => setChoice({ task: task.id, version: task.version, id: event.target.value })}>
          <option value="">{t('task.reviewer.none')}</option>
          {reviewers.map((member) => (
            <option key={member.id} value={member.id}>{personName(member.displayName, member.kind)}</option>
          ))}
        </Select>
      </div>
    </div>
  ) : null;
  const actionButtons = actions.map((action, index) => (
    <Button
      key={action.kind}
      // 판단 단계를 통과시키는 것은 사람의 결정이다.
      variant={index === 0 && action.kind !== 'unstart' ? (action.pass ? 'turn' : 'primary') : 'default'}
      disabled={busy}
      // 좁은 화면의 되돌리기는 짧게 적고, 어디로 돌아가는지는 이름으로 읽힌다.
      aria-label={narrow && action.kind === 'back' ? actionText.label(action) : undefined}
      onClick={() =>
        void send(
          // 시작할 때는 저장하지 않은 입력도 함께 보낸다. 책임자를 고르고 바로 시작하는 경우가 많다.
          () => api.updateTask(task, action.kind === 'start' ? { ...changesOf(task, draft), ...changeOf(action) } : {
            ...changeOf(action),
            ...(action.kind === 'next' && reviewerId && { reviewerId }),
          }),
          actionText.done(action, task.title),
        )
      }
    >
      {narrow && action.kind === 'back' ? t('act.back.short') : actionText.label(action)}
    </Button>
  ));
  const statusTag = <Tag tone={STATUS_TONE[task.status] ?? 'neutral'}>{t(`status.${task.status}` as MessageKey)}</Tag>;
  const currentStep = open && task.stepPosition !== null ? (task.steps[task.stepPosition - 1] ?? null) : null;

  // 결정 사항과 AI의 작업 상태는 읽는 글보다 먼저 둔다. 답을 기다리거나 확인할 것이 있으면 내용을 읽기 전에 보인다.
  const decisionPanels = (
    <>
      <TaskDecisions decisions={task.decisions} total={task.decisionTotal} />
      {work === null ? null : <AgentWorkNow work={work} open={open} />}
      <AgentDecisions items={task.agentDecisions} />
    </>
  );
  // 기록은 길어질 수 있어 내용 아래에 둔다.
  const workLog = work === null ? null : <AgentWorkLog key={task.id} work={work} />;
  const detailPanel = (
    <form id={formId} onSubmit={(event) => void save(event)} noValidate>
      <Panel
        id="task-detail-title"
        title={t('task.section.detail')}
        // 평소에는 읽는 화면이다. 고칠 때만 입력란으로 바꾼다.
        action={
          editing || !(editable || requesting) ? null : (
            <Button size="xs" disabled={busy} onClick={() => setEditing(true)}>
              {t(requesting ? 'requests.start' : 'task.edit')}
            </Button>
          )
        }
      >
        {editing ? (
          <div className="flex flex-col gap-5">
            <Field label={t('task.field.title')} htmlFor={ids.title}>
              <Input id={ids.title} value={draft.title} maxLength={200} autoComplete="off" disabled={busy} onChange={(event) => set('title', event.target.value)} />
            </Field>
            {(['goal', 'criteria'] as const).map((field) => (
              <Field key={field} label={t(`task.field.${field}`)} htmlFor={ids[field]} hint={t(`task.field.${field}.hint`)}>
                {/* 입력란은 글 길이에 맞춰 늘어난다. 안에서 따로 스크롤하지 않는다. */}
                <Textarea id={ids[field]} rows={Math.min(40, Math.max(4, draft[field].split('\n').length + 1))} value={draft[field]} maxLength={10000} disabled={busy} onChange={(event) => set(field, event.target.value)} />
              </Field>
            ))}
            {requesting ? requestNoteField : null}
            <div className="flex gap-2">
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft(draftOf(task));
                  setEditing(false);
                }}
              >
                {t('confirm.cancel')}
              </Button>
              {requesting ? (
                requestSendButton
              ) : (
                <Button type="submit" disabled={busy}>
                  {t('task.save')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {(['goal', 'criteria'] as const).map((field) => (
              <Part key={field} id={`${ids[field]}-read`} title={t(`task.field.${field}`)}>
                <Prose text={task[field]} empty={t(`task.field.${field}.empty`)} />
              </Part>
            ))}
          </div>
        )}
      </Panel>
    </form>
  );

  const subPanel =
    task.parentId === null ? (
      <Panel
        id="task-sub-title"
        title={t('task.subtasks.title')}
        note={task.children.length === 0 ? null : `${subtasksDone}/${task.subtasks.total}`}
        footer={editable ? <QuickAdd projectId={project.id} parentId={task.id} onAdded={() => void reload()} /> : null}
        flush
      >
        {task.children.length === 0 ? (
          <EmptyNote>{t('task.subtasks.empty')}</EmptyNote>
        ) : (
          <Rows>
            {task.children.map((child) => (
              <Row key={child.id} href={`/projects/${project.id}/tasks/${child.id}`} onNavigate={onLinkClick} title={child.title} sub={t(`status.${child.status}` as MessageKey)}>
                <Who name={child.owner?.displayName ?? null} kind={shapeOf(child.owner?.kind)} none={t('task.owner.none')} />
                <Text tone="faint" size="xs">
                  <Due task={child} today={today} />
                </Text>
              </Row>
            ))}
          </Rows>
        )}
      </Panel>
    ) : null;

  const linksPanel = (
    <Links
      task={task}
      editable={editable}
      busy={busy}
      onLink={(predecessorId) => void send(() => api.linkTask(task, predecessorId), t('task.links.added'))}
      onUnlink={(predecessor) => void send(() => api.unlinkTask(task, predecessor.id), t('task.links.removed', { title: predecessor.title }))}
    />
  );

  const requestsPanel = (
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
  );

  const pullPanel = (
    <PullRequests reviewerId={reviewerId} key={task.id + ':' + inspectionRefresh} send={send} task={task} busy={busy || editingResult}
      change={(number, link) => send(() => api.setPull(task, number, link), t(link ? 'github.added' : 'github.removed'))} />
  );

  const resultPanel = (
    <Panel
      id="task-result-title"
      title={t('task.field.result')}
      action={
        editingResult || !editable ? null : (
          <Button size="xs" disabled={busy} onClick={() => setEditingResult(true)}>
            {t(task.result.trim() === '' ? 'task.result.write' : 'task.edit')}
          </Button>
        )
      }
      footer={
        task.files.length === 0 && !task.canAttach ? null : (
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
        )
      }
    >
      {editingResult ? (
        <form
          className="flex flex-col gap-3"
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
          {/* 입력란은 글 길이에 맞춰 늘어난다. 줄과 칸을 맞춰 적기 쉽게 글자 폭이 같은 글꼴을 쓴다. */}
          <Textarea id={ids.result} code aria-label={t('task.field.result')} rows={Math.min(40, Math.max(8, draft.result.split('\n').length + 1))} value={draft.result} maxLength={20000} disabled={busy} onChange={(event) => set('result', event.target.value)} />
          <Text tone="faint" size="xs" block>
            {t('task.field.result.hint')}
          </Text>
          <div className="flex gap-2">
            <Button
              onClick={() => {
                set('result', task.result);
                setEditingResult(false);
              }}
            >
              {t('confirm.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('task.save')}
            </Button>
          </div>
        </form>
      ) : (
        <Prose text={task.result} empty={t('task.field.result.empty')} heading="h3" />
      )}
    </Panel>
  );

  const historyPanel = <History history={task.history} />;

  // 세부 정보의 입력란. 넓은 화면에서는 오른쪽 칸에, 좁은 화면에서는 아래에서 올라오는 창에 둔다.
  const planFields = (
    <div className="flex flex-col gap-4">
      <Field label={t('task.field.owner')} htmlFor={ids.owner}>
        <Select id={ids.owner} value={draft.ownerId} disabled={locked} onChange={(event) => set('ownerId', event.target.value)}>
          <option value="">{t('task.owner.none')}</option>
          {owners.map((member) => (
            <option key={member.id} value={member.id}>
              {personName(member.displayName, member.kind)}
            </option>
          ))}
          {/* 프로젝트를 떠난 사람이 책임자로 남아 있으면 그 이름도 보여 준다. */}
          {task.owner !== null && !owners.some((member) => member.id === task.owner!.id) ? <option value={task.owner.id}>{personName(task.owner.displayName, task.owner.kind)}</option> : null}
        </Select>
      </Field>
      <Field label={t('task.field.priority')} htmlFor={ids.priority}>
        <Select id={ids.priority} value={draft.priority} disabled={locked} onChange={(event) => set('priority', event.target.value as Priority)}>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {t(`priority.${priority}` as MessageKey)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('task.field.start')} htmlFor={ids.start}>
        <Input id={ids.start} type="date" value={draft.start} max={draft.due === '' ? undefined : draft.due} disabled={locked} onChange={(event) => set('start', event.target.value)} />
      </Field>
      <Field label={t('task.field.due')} htmlFor={ids.due}>
        <Input id={ids.due} type="date" value={draft.due} min={draft.start === '' ? undefined : draft.start} disabled={locked} onChange={(event) => set('due', event.target.value)} />
      </Field>
      <Checkbox checked={draft.reviewRequired} disabled={locked || requesting} hint={t('task.field.review.hint')} onChange={(event) => set('reviewRequired', event.target.checked)}>
        {t('task.field.review')}
      </Checkbox>
      <Checkbox checked={draft.docsRequired} disabled={locked || requesting} hint={t('task.field.docs.hint')} onChange={(event) => set('docsRequired', event.target.checked)}>
        {t('task.field.docs')}
      </Checkbox>
      {editable ? (
        <Button type="submit" form={formId} disabled={busy}>
          {t('task.save')}
        </Button>
      ) : null}
      {/* 내용을 고치는 중에는 이유와 보내기 단추를 내용 쪽에 둔다. 좁은 화면에서는 이 칸이 접혀 있다. */}
      {requesting && !editing ? (
        <>
          {requestNoteField}
          {requestSendButton}
        </>
      ) : null}
    </div>
  );
  // 덜 쓰는 동작: 보류, 삭제, 취소와 다시 열기. 좁은 화면에서는 창을 닫고 나서 사유나 확인을 묻는다.
  const planActions = task.canManage ? (
    <div className="flex flex-wrap gap-2">
      {open && task.hold === null ? (
        <Button
          disabled={busy}
          onClick={() => {
            setMore(false);
            setReasonFor('hold');
          }}
        >
          {t('task.hold')}
        </Button>
      ) : null}
      {open && task.hold !== null ? (
        <Button
          disabled={busy}
          onClick={() => {
            setMore(false);
            void send(() => api.unholdTask(task), t('task.unheld'));
          }}
        >
          {t('task.unhold')}
        </Button>
      ) : null}
      <Button variant="quietDanger" disabled={busy} onClick={() => void remove()}>
        {t('task.delete')}
      </Button>
      {open ? (
        <Button
          variant="quietDanger"
          disabled={busy}
          onClick={() => {
            setMore(false);
            setReasonFor('cancel');
          }}
        >
          {t('task.cancel')}
        </Button>
      ) : (
        <Button
          disabled={busy}
          onClick={() => {
            setMore(false);
            setReasonFor('reopen');
          }}
        >
          {t('task.reopen')}
        </Button>
      )}
    </div>
  ) : null;

  return (
    <div className={stackClass}>
      <div className="flex flex-col gap-2">
        {back}
        {narrow ? (
          <>
            {/* 좁은 화면: 읽는 글이 먼저 오도록 제목 아래 한 줄에 상태, 지금 단계, 책임자, 마감, 우선순위만 둔다. 고치는 입력은 아래 줄의 창에 있다. */}
            <PageHead title={task.title} />
            <PageFacts>
              {statusTag}
              {currentStep === null ? null : <span>{t('task.step.at', { step: stepName(currentStep), at: task.stepPosition!, total: task.steps.length })}</span>}
              <Who name={task.owner?.displayName ?? null} kind={shapeOf(task.owner?.kind)} none={t('task.owner.none')} />
              <Due task={task} today={today} />
              <PriorityLabel priority={task.priority}>{t(`priority.${task.priority}` as MessageKey)}</PriorityLabel>
            </PageFacts>
          </>
        ) : (
          <PageHead
            title={task.title}
            actions={
              actions.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-2" role="group" aria-label={t('task.status.label')}>
                  {reviewerSelect}
                  {actionButtons}
                </div>
              ) : null
            }
          >
            {statusTag}
          </PageHead>
        )}
        <CurrentReviewer key={task.id + ':' + task.version} task={task} members={owners}
          busy={busy || editing || editingResult || editingFlow || Object.keys(changesOf(task, draft)).length > 0}
          save={(reviewerId) => send(() => api.updateTask(task, { reviewerId }), t('task.saved'))} />
        {narrow ? reviewerSelect : null}
        {project.mockRuns ? <MockRun key={task.id} task={task} /> : null}
        {task.createdBy === null && task.parent === null ? null : (
          <Text tone="faint" size="xs" block>
            {task.createdBy === null ? null : t('task.meta', { name: personName(task.createdBy.displayName, task.createdBy.kind), date: date(task.createdAt) })}
            {task.parent === null ? null : (
              <>
                {task.createdBy === null ? null : ', '}
                {t('task.parent')}:{' '}
                <TextLink href={`/projects/${project.id}/tasks/${task.parent.id}`} onClick={onLinkClick}>
                  {task.parent.title}
                </TextLink>
              </>
            )}
          </Text>
        )}
      </div>
      {/* 무엇 때문에 멈춰 있는지. 누르면 그 탭이 열린다. 책임자, 마감, 우선순위는 세부 정보 칸 한 곳에만 둔다. */}
      {openDecisions + openRequests + waitingOn + task.subtasks.open === 0 ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Text tone="faint" size="xs">
            {t('task.facts.waiting')}
          </Text>
          {openDecisions === 0 ? null : (
            <Button size="xs" onClick={() => setTab('detail')}>
              {t('decision.open', { count: openDecisions })}
            </Button>
          )}
          {openRequests === 0 ? null : (
            <Button size="xs" onClick={() => setTab('requests')}>
              {t('requests.open', { count: openRequests })}
            </Button>
          )}
          {waitingOn === 0 ? null : (
            <Button size="xs" onClick={() => setTab('links')}>
              {t('task.links.waiting', { count: waitingOn })}
            </Button>
          )}
          {task.subtasks.open === 0 ? null : (
            <Button size="xs" onClick={() => setTab('sub')}>
              {t('task.subtasks.count', { done: subtasksDone, total: task.subtasks.total })}
            </Button>
          )}
        </div>
      )}
      {task.statusReason === null || open ? null : <Note>{t('task.statusReason', { reason: task.statusReason })}</Note>}
      {task.canEdit || !open ? null : <Note>{t(requesting ? 'requests.hint' : 'task.readonly')}</Note>}
      {task.hold === null ? null : (
        <Note tone="stop" standing>
          {t('task.hold.note', { name: task.hold.by === null ? '' : personName(task.hold.by, task.hold.byKind), reason: task.hold.reason })}
        </Note>
      )}
      {waitsForDecision ? <Note tone="turn">{t('reason.task.decision_pending')}</Note> : null}
      {waitsForSubtasks ? <Note>{t('reason.task.subtasks_open')}</Note> : null}

      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4 lg:flex-1">
          {narrow ? (
            <>
              {/* 옆으로 밀지 않는 한 줄의 흐름. 다른 업무로 넘어가면 고른 단계를 잊는다. */}
              <Flow key={task.id} task={task} line />
              {editFlow && <div className="flex justify-end">{editFlow}</div>}

              <Tabs<NarrowKey> id={tabId} label={t('task.tabs.label')} items={narrowTabs} active={narrowActive} onChange={pickNarrow} />

              <div id={`${tabId}-detail-panel`} className="flex flex-col gap-4" role="tabpanel" aria-labelledby={`${tabId}-detail`} hidden={narrowActive !== 'detail'}>
                {decisionPanels}
                {detailPanel}
                {workLog}
              </div>
              <div id={`${tabId}-related-panel`} className="flex flex-col gap-4" role="tabpanel" aria-labelledby={`${tabId}-related`} hidden={narrowActive !== 'related'}>
                {subPanel}
                {linksPanel}
              </div>
              <div id={`${tabId}-log-panel`} className="flex flex-col gap-4" role="tabpanel" aria-labelledby={`${tabId}-log`} hidden={narrowActive !== 'log'}>
                {requestsPanel}
                {historyPanel}
              </div>
            </>
          ) : (
            <>
              <Panel id="task-flow-title" action={editFlow} title={t('flow.title')} note={<FlowLegend step={t('flow.legend.step')} gate={t('flow.legend.gate')} back={t('flow.legend.back')} />} flush>
                {/* 다른 업무로 넘어가면 고른 단계를 잊는다. */}
                <Flow key={task.id} task={task} />
              </Panel>

              <Tabs<TabKey> id={tabId} label={t('task.tabs.label')} items={tabs} active={active} onChange={setTab} />

              <div id={`${tabId}-detail-panel`} className="flex flex-col gap-4" role="tabpanel" aria-labelledby={`${tabId}-detail`} hidden={active !== 'detail'}>
                {decisionPanels}
                {detailPanel}
                {workLog}
              </div>

              <div id={`${tabId}-sub-panel`} role="tabpanel" aria-labelledby={`${tabId}-sub`} hidden={active !== 'sub'}>
                {subPanel}
              </div>

              <div id={`${tabId}-links-panel`} role="tabpanel" aria-labelledby={`${tabId}-links`} hidden={active !== 'links'}>
                {linksPanel}
              </div>

              <div id={`${tabId}-requests-panel`} role="tabpanel" aria-labelledby={`${tabId}-requests`} hidden={active !== 'requests'}>
                {requestsPanel}
              </div>

              <div id={`${tabId}-history-panel`} role="tabpanel" aria-labelledby={`${tabId}-history`} hidden={active !== 'history'}>
                {historyPanel}
              </div>
            </>
          )}
          {/* 화면 폭이 바뀌어도 검수 중인 커밋, 항목별 입력과 의견을 유지한다. */}
          <div id={`${tabId}-result-panel`} className="flex flex-col gap-4" role="tabpanel" aria-labelledby={`${tabId}-result`} hidden={active !== 'result'}>
            {pullPanel}
            {resultPanel}
          </div>
        </div>
        {!narrow && (
          <aside className="order-first min-w-0 lg:sticky lg:top-4 lg:order-none lg:w-aside lg:flex-none" aria-label={t('task.side.label')}>
            <Fold
              id="task-plan-title"
              title={t('task.section.plan')}
              facts={
                <>
                  <span>{task.owner === null ? t('task.owner.none') : personName(task.owner.displayName, task.owner.kind)}</span>
                  {late ? (
                    <Text tone="stop" strong>
                      {t('task.due.on', { date: date(task.due!) })}
                    </Text>
                  ) : (
                    <span>{task.due === null ? t('task.due.none') : t('task.due.on', { date: date(task.due) })}</span>
                  )}
                  <span>{t(`priority.${task.priority}` as MessageKey)}</span>
                </>
              }
              footer={planActions}
            >
              {planFields}
            </Fold>
          </aside>
        )}
      </div>
      {narrow && (
        <>
          {/* 지금 할 일은 화면 아래에 붙어 있다. 세부 정보와 덜 쓰는 동작은 … 단추로 여는 창에 있다. */}
          <ActionBar
            label={t('task.bar.label')}
            lead={
              actions.length === 0 ? undefined : (
                <IconButton label={t('task.more')} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}>
                  <Ellipsis className="size-4" aria-hidden="true" />
                </IconButton>
              )
            }
          >
            {actions.length === 0 ? (
              <Button aria-label={t('task.more')} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}>
                <Ellipsis className="size-4 flex-none" aria-hidden="true" />
                {t('task.section.plan')}
              </Button>
            ) : (
              actionButtons
            )}
          </ActionBar>
          <Sheet open={more} title={t('task.section.plan')} close={t('sheet.close')} footer={planActions} onClose={() => setMore(false)}>
            {planFields}
          </Sheet>
        </>
      )}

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
      {editingFlow && (
        <FlowEditor task={task} busy={busy} close={() => setEditingFlow(false)} save={(steps) => {
          const proposed = task.status !== 'todo';
          void send(() => api.editFlow(task, steps), t(proposed ? 'flow.sent' : 'task.saved')).then(ok => {
            setEditingFlow(false);
            if (ok && proposed) setTab('requests');
          });
        }} />
      )}
      {dialog}
    </div>
  );
}

/** 취소하거나 다시 열거나 보류할 때 사유를 받는다. */
function ReasonDialog({ kind, onClose, onSubmit }: { kind: 'cancel' | 'reopen' | 'hold'; onClose(): void; onSubmit(reason: string): void }) {
  const { t } = useI18n();
  const formId = useId();
  const inputId = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reason.trim() === '') {
      setMissing(true);
      return;
    }
    onSubmit(reason.trim());
  }

  return (
    <Dialog
      open
      title={t(`task.${kind}.title`)}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('confirm.cancel')}</Button>
          <Button variant={kind === 'cancel' ? 'danger' : 'primary'} type="submit" form={formId}>
            {t(`task.${kind}`)}
          </Button>
        </>
      }
    >
      <p>{t(`task.${kind}.body`)}</p>
      <form id={formId} onSubmit={submit} noValidate>
        <Field label={t('task.reason')} htmlFor={inputId} error={missing ? t('task.reason.required') : null}>
          <Textarea
            id={inputId}
            value={reason}
            maxLength={2000}
            autoFocus
            aria-invalid={missing}
            onChange={(event) => {
              setReason(event.target.value);
              setMissing(false);
            }}
          />
        </Field>
      </form>
    </Dialog>
  );
}
