import { useEffect, useId, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, ApiError, type DeletionImpact } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { navigate, useSearch } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { Input } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { StatusDot } from '../ui/StatusDot.js';
import { Text } from '../ui/Text.js';

export function ProjectDeletion({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const settings = `/projects/${projectId}/settings`;
  const returnTo = settings + '?deletion=1';
  const open = new URLSearchParams(useSearch()).get('deletion') === '1';
  return (
    <Panel id="deletion-title" title={t('deletion.title')}>
      <div className="flex flex-col items-start gap-3">
        <Text block>{t('deletion.effect')}</Text>
        <Button variant="quietDanger" aria-haspopup="dialog" onClick={() => navigate(returnTo)}>{t('deletion.open')}</Button>
      </div>
      {open ? <DeletionDialog projectId={projectId} returnTo={returnTo} close={() => navigate(settings)} /> : null}
    </Panel>
  );
}

// 주소는 창만 연다. 새 로그인에서의 본인 확인 여부와 대상은 서버 응답으로만 판단한다.
function DeletionDialog({ projectId, returnTo, close }: { projectId: string; returnTo: string; close(): void }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const nameId = useId();
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const { result, reload } = useLoad(() => api.deletionImpact(projectId, offset), String(offset));
  const impact = result.state === 'ready' ? result.data : null;
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  // 응답을 잃었을 때 같은 변경만 같은 번호로 다시 보낸다.
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const until = impact?.reauthUntil;
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(until) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  const verified = !!until && !expired;
  const login = '/auth/login?' + new URLSearchParams({ reauthProject: projectId, returnTo });

  async function send() {
    if (busy || !impact || !verified || name !== impact.name) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.requestDeletion(projectId, impact.version, name, operationId);
      decisionsChanged();
      navigate('/');
      toast(t('deletion.done'));
    } catch (error) {
      if (error instanceof ApiError && error.message === 'project.reauth_required') {
        setExpired(true);
        setName('');
      } else if (error instanceof ApiError && error.status === 409) {
        setProblem(t('deletion.changed'));
        setOperationId(crypto.randomUUID());
        setName('');
        if (offset === 0) await reload();
        else setOffset(0);
      } else if (error instanceof ApiError && error.message === 'project.name_mismatch') {
        setMismatch(true);
      } else {
        setProblem(errorText(error));
      }
      setBusy(false);
    }
  }

  return (
    <Dialog open title={t('deletion.title')} onClose={() => { if (!busy) close(); }} actions={
      <>
        <Button disabled={busy} onClick={close}>{t('confirm.cancel')}</Button>
        {!impact ? null : verified ? (
          <Button variant="danger" disabled={busy || name !== impact.name || mismatch} onClick={() => void send()}>
            {t(busy ? 'deletion.sending' : 'deletion.send')}
          </Button>
        ) : <Button href={login} variant="primary">{t('deletion.login')}</Button>}
      </>
    }>
      {result.state !== 'ready' ? <LoadState result={result} retry={() => void reload()} /> : (
        <>
          <Text block size="base">{t('deletion.effect')}</Text>
          <Impact impact={result.data} expanded={expanded} toggle={() => setExpanded(!expanded)} offset={offset} busy={busy} changePage={(next) => {
            setName('');
            setMismatch(false);
            setOperationId(crypto.randomUUID());
            setOffset(next);
          }} />
          {problem ? <Note tone="stop">{problem}</Note> : null}
          <div className="flex min-w-0 flex-col gap-2">
            <Text size="base" tone="text" strong><bdi translate="no" className="whitespace-pre-wrap">{result.data.name}</bdi></Text>
            {verified ? (
              <Field label={t('deletion.name')} htmlFor={nameId} hint={t('deletion.exact')} error={mismatch ? t('deletion.mismatch') : null}>
                <Input id={nameId} name="projectName" autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy}
                  value={name} aria-invalid={mismatch} onChange={(event) => { setName(event.target.value); setMismatch(false); }}
                  onBlur={() => setMismatch(name !== '' && name !== result.data.name)} />
              </Field>
            ) : expired ? <Note tone="stop">{t('deletion.expired')}</Note> : <Text>{t('deletion.verify')}</Text>}
          </div>
        </>
      )}
    </Dialog>
  );
}

const PAGE_SIZE = 20;

function Impact({ impact, expanded, toggle, offset, busy, changePage }: {
  impact: DeletionImpact;
  expanded: boolean;
  toggle(): void;
  offset: number;
  busy: boolean;
  changePage(offset: number): void;
}) {
  const { t, lang } = useI18n();
  const { repository, ongoing, unconfirmedRuns } = impact;
  const total = impact.active + impact.review;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {(['members', 'tasks', 'documents'] as const).map((key) => (
            <Text key={key} size="base" tone="text" strong>{t(`deletion.${key}`, { count: impact[key].toLocaleString(lang) })}</Text>
          ))}
        </div>
        <Text>{t('deletion.scope')}</Text>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {(['active', 'review'] as const).map((status) => (
          <span key={status} className="flex items-center gap-1.5">
            <StatusDot status={status} />
            <Text tone="text">{t(`deletion.${status}`, { count: impact[status].toLocaleString(lang) })}</Text>
          </span>
        ))}
        {total > 0 || offset > 0 ? (
          <Button size="sm" aria-expanded={expanded} onClick={toggle}>{t(expanded ? 'deletion.hide' : 'deletion.show')}</Button>
        ) : null}
      </div>
      {expanded ? (
        <>
          <ul className="flex flex-col gap-1.5">
            {ongoing.map((task) => (
              <li key={task.id} className="flex gap-3">
                <span className="flex-none"><Text>{t(`status.${task.status}`)}</Text></span>
                <Text tone="text">{task.title}</Text>
              </li>
            ))}
          </ul>
          {offset > 0 || total > PAGE_SIZE ? (
            <div className="flex justify-between gap-2">
              <Button disabled={busy || !offset} onClick={() => changePage(offset - PAGE_SIZE)}>{t('deletion.prev')}</Button>
              <Button disabled={busy || offset + PAGE_SIZE >= total} onClick={() => changePage(offset + PAGE_SIZE)}>{t('deletion.next')}</Button>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="flex flex-col gap-1">
        <Text tone="text" strong>{repository.connected ? repository.name ?? t('deletion.repository') : t('deletion.none')}</Text>
        <Text>{t('deletion.github')}</Text>
      </div>
      {unconfirmedRuns > 0 ? <Note tone="stop" standing>{t('deletion.runs', { count: unconfirmedRuns })}</Note> : null}
      <Text>{t('deletion.retain')}</Text>
    </div>
  );
}
