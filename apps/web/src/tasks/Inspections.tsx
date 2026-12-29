import { useId, useState } from 'react';
import { api, type Inspection, type Inspections, type Pulls, type TaskDetail, type Verdict } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { shapeOf } from '../lib/people.js';
import { useRevisit } from '../lib/revisit.js';
import { Who } from '../ui/Avatar.js';
import { Button } from '../ui/Button.js';
import { Field } from '../ui/Field.js';
import { Select, Textarea } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { inspectionStep } from './rules.js';
import { useStepName } from './steps.js';

interface Props {
  task: TaskDetail;
  busy: boolean;
  send(run: () => Promise<unknown>, done: string): Promise<boolean>;
  refresh(): Promise<void>;
  pulls: Pulls | null;
}

type Mode = 'record' | 'exception' | 'solo';

function Reference({ notes }: { notes: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return notes && <div className="min-w-0">
    <Button variant="quiet" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t('inspect.reference')} {open ? '−' : '+'}
    </Button>
    {open && <Note><bdi>{notes}</bdi></Note>}
  </div>;
}

function RecordRow({ item, latest, task }: { item: Inspection; latest: boolean; task: TaskDetail }) {
  const { t, dateTime } = useI18n();
  const step = useStepName();
  const [expanded, setExpanded] = useState(false);
  const inspected = inspectionStep(task.history, item)
    ?? (item.reason === null ? task.steps.find(s => s.key === item.step) : null);
  const valid = !item.reason && item.verdict === 'pass';
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Tag tone={valid ? 'ok' : item.reason ? 'neutral' : 'turn'}>{t(`inspect.${item.verdict}`)}</Tag>
      <Who name={item.by.displayName} kind={shapeOf(item.by.kind)} none="" />
      {item.creator && <Tag tone="line">{t('inspect.creator')}</Tag>}
      <Text size="xs">{dateTime(item.at)}</Text>
      <Button size="xs" variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t(expanded ? 'inspect.less' : 'inspect.more')}
      </Button>
    </div>
    {item.reason && <Text tone={latest ? 'stop' : 'quiet'}>{t('inspect.invalid')} — {t(`inspect.${item.reason}`)}</Text>}
    {(latest || expanded) && <Text block tone="text"><bdi>{expanded || item.opinion.length <= 140 ? item.opinion : Array.from(item.opinion).slice(0, 140).join('') + '…'}</bdi></Text>}
    {expanded && <>
      <Text size="xs">{inspected ? step(inspected) + ' / ' : ''}{t('inspect.revision', { revision: item.revision })}</Text>
      {item.heads.map(({ number, head }) => <Text size="xs" key={number}>#{number} {head}</Text>)}
      <Reference notes={item.reference} />
      {item.results.map((value, index) => <div key={index} className="flex items-start gap-2">
        <Tag tone={value === 'changes' ? 'turn' : 'line'}>{t(`inspect.${value}`)}</Tag>
        <Text>{item.criteria[index] || t('task.field.result')}</Text>
      </div>)}
    </>}
  </div>;
}

function Editor({ state, task, pulls, busy, send, refresh, close, mode }: Props & {
  state: Inspections; close(): void; mode: Mode;
}) {
  const { t } = useI18n();
  const id = useId();
  const exception = mode !== 'record';
  const [opinion, setOpinion] = useState('');
  const [answers, setAnswers] = useState<Array<Verdict | ''>>(() => state.criteria.map(() => ''));
  const [verdict, setVerdict] = useState<Verdict | ''>('');
  // 입력 중 조회된 새 커밋으로 검수자가 본 값을 바꾸지 않는다.
  const [heads] = useState(() => pulls?.items.flatMap((pr) => pr.current ? [{ number: pr.number, head: pr.current.head }] : []) ?? []);
  const canPass = state.canPass && !answers.includes('changes');
  const ready = !busy && opinion.trim() && (exception || (verdict && (verdict !== 'pass' || canPass) && !answers.includes('')));
  async function submit(advance: boolean) {
    if (!ready || (!exception && !verdict)) return;
    const params = mode === 'solo' ? { solo: { reason: opinion, heads } }
      : mode === 'exception' ? { exceptionReason: opinion } : {
      inspection: { heads, opinion, results: answers as Verdict[], verdict: verdict as Verdict },
    };
    const ok = await send(() => api.inspect(task, { ...params, ...(advance && { step: 'next' as const }) }),
      t(advance ? 'inspect.moved' : 'inspect.saved'));
    if (ok) close();
    else await refresh();
  }
  return <div className="flex min-w-0 flex-col gap-2">
    {mode !== 'exception' && heads.map(({ number, head }) => <Text key={number} size="xs">#{number} {head}</Text>)}
    {exception ? <Note tone="turn">{t(mode === 'solo' ? 'inspect.soloWarning' : 'inspect.warning')}</Note> : <>
      {!state.canPass && <Note>{t('inspect.participant')}</Note>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Reference notes={state.reference} />
        <Button size="sm" disabled={busy} onClick={() => {
          setAnswers(state.criteria.map(() => 'pass'));
          if (state.canPass) setVerdict('pass');
        }}>{t('inspect.fill')}</Button>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
      {state.criteria.map((label, i) => <div key={i} className="flex items-center gap-3">
        <label htmlFor={id + i} className="min-w-0 flex-1"><Text tone="text">{label || t('task.field.result')}</Text></label>
        <div className="w-pick shrink-0">
        <Select id={id + i} value={answers[i]} disabled={busy} onChange={(e) => {
          const answer = e.target.value as Verdict;
          setAnswers(answers.map((v, j) => i === j ? answer : v));
          if (answer === 'changes') setVerdict('changes');
        }}>
          <option value="" disabled>{t('inspect.choose')}</option>
          <option value="pass">{t('inspect.pass')}</option>
          <option value="changes">{t('inspect.changes')}</option>
        </Select>
        </div>
      </div>)}
      <div className="flex items-center justify-between gap-3 pt-2">
        <label htmlFor={id + 'verdict'}><Text strong tone="text">{t('inspect.verdict')}</Text></label>
        <div className="w-pick shrink-0">
        <Select id={id + 'verdict'} value={verdict} disabled={busy} onChange={(e) => setVerdict(e.target.value as Verdict)}>
          <option value="" disabled>{t('inspect.choose')}</option>
          {canPass && <option value="pass">{t('inspect.pass')}</option>}
          <option value="changes">{t('inspect.changes')}</option>
        </Select>
        </div>
      </div>
      </div>
    </>}
    <Field htmlFor={id} label={t(mode === 'solo' ? 'inspect.soloReason' : exception ? 'inspect.reason' : 'inspect.opinion')}>
      <Textarea id={id} rows={2} maxLength={2000} value={opinion} disabled={busy} onChange={(e) => setOpinion(e.target.value)} />
    </Field>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="quiet" disabled={busy} onClick={close}>{t('inspect.cancel')}</Button>
      {!exception && <Button disabled={!ready} onClick={() => void submit(false)}>{t('inspect.save')}</Button>}
      {state.canMove && (exception || verdict === 'pass') && <Button variant="turn" disabled={!ready}
        onClick={() => void submit(true)}>{t(exception ? 'inspect.bypass' : 'inspect.both')}</Button>}
    </div>
  </div>;
}

export function InspectionPanel(props: Props) {
  const { task, pulls, busy } = props;
  const { t } = useI18n();
  const [editing, setEditing] = useState<Mode | null>(null);
  const [history, setHistory] = useState(false);
  const [offset, setOffset] = useState(0);
  const { result, reload } = useLoad(() => api.inspections(task.id, offset), task.id + ':' + task.version + ':' + offset);
  useRevisit(() => void reload(), pulls?.items.length ? 30_000 : undefined);
  if (result.state === 'error') return <Note tone="stop">{t('app.loadFailed')}</Note>;
  if (result.state !== 'ready') return null;
  const state = result.data;
  if (!state.total && !pulls?.items.length) return null;
  const current = offset === 0 ? state.items[0] : undefined;
  const available = !!pulls?.items.length && pulls.items.every((item) => item.current);
  const valid = current?.verdict === 'pass' && !current.reason && available && state.version === task.version
    && current.heads.length === pulls?.items.length && current.heads.every(({ number, head }, i) =>
      number === pulls.items[i]?.number && head === pulls.items[i]?.current?.head);
  const showEditor = !!pulls?.items.length && state.canRecord && state.version === task.version && !offset;
  return <Panel id="inspection-title" title={t('inspect.title')} note={valid ? t('inspect.valid') : null}
    action={showEditor && !editing && (available || state.canMove) && <Button size="sm" disabled={busy}
      onClick={() => setEditing(available ? 'record' : 'exception')}>{t(available ? 'inspect.record' : 'inspect.bypass')}</Button>}>
    <div className="flex min-w-0 flex-col gap-3">
      {current ? <RecordRow task={task} key={current.at} item={current} latest /> : !offset && !editing && <Text>{t('inspect.none')}</Text>}
      {current?.reason && state.canRecord && <Text strong>{t('inspect.again')}</Text>}
      {showEditor && !editing && available && !valid && state.canSolo &&
        <div><Button size="sm" disabled={busy} onClick={() => setEditing('solo')}>{t('inspect.solo')}</Button></div>}
      {showEditor && editing && <Editor {...props} state={state} mode={editing}
        close={() => setEditing(null)} refresh={async () => { await Promise.all([props.refresh(), reload()]); }} />}
      {state.total > 1 && <>
        <div><Button variant="quiet" size="sm" aria-expanded={history} onClick={() => { setHistory(!history); setOffset(0); }}>
          {t('inspect.previous', { count: state.total - 1 })}
        </Button></div>
        {history && state.items.slice(offset ? 0 : 1).map((item) => <RecordRow task={task} key={item.at} item={item} latest={false} />)}
        {history && state.total > 5 && <div className="flex gap-2">
          <Button disabled={!offset} onClick={() => setOffset(offset - 5)}>{t('alerts.prev')}</Button>
          <Button disabled={offset + 5 >= state.total} onClick={() => setOffset(offset + 5)}>{t('alerts.next')}</Button>
        </div>}
      </>}
    </div>
  </Panel>;
}
