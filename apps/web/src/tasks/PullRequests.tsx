import { InspectionPanel } from './Inspections.js';
import { useConfirm } from '../feedback.js';
import { useState } from 'react';
import { api, type PullInput, type TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { useRevisit } from '../lib/revisit.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { Textarea, Input } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { TextLink } from '../ui/TextLink.js';
import { Tag } from '../ui/Tag.js';

type RefusedDraft = Extract<PullInput, { title: string }> & { message: string };

export function PullRequests({ task, busy, change, send }: {
  send(run: () => Promise<unknown>, done: string | (() => string)): Promise<boolean>;
  task: TaskDetail; busy: boolean; change(number: number, link: boolean): Promise<boolean>;
}) {
  const { t, dateTime } = useI18n();
  const { ask, dialog } = useConfirm();
  const [refused, setRefused] = useState<RefusedDraft | null>(null);
  const [number, setNumber] = useState('');
  const { result, reload } = useLoad(() => api.pulls(task.id), task.id + ':' + task.version);
  useRevisit(() => void reload(), result.state === 'ready' && result.data === null ? undefined : 30_000);
  if (result.state === 'error') return <Note>{t('github.unverified')}</Note>;
  if (result.state !== 'ready') return null;
  const inspection = <InspectionPanel key={task.version} task={task} busy={busy} send={send} refresh={reload} pulls={result.data} />;
  if (!result.data) return inspection;
  const { items, editable, creation } = result.data;
  if (!editable && !items.length && !creation?.requests.length) return inspection;
  const valid = /^[1-9][0-9]{0,9}$/.test(number) && Number(number) <= 2147483647;
  const linkForm = editable ? (
    <form className="flex items-center gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (valid && !busy) void change(Number(number), true).then((ok) => { if (ok) setNumber(''); });
    }}>
      <Input name="pr" autoComplete="off" inputMode="numeric" maxLength={10} aria-label={t('github.number')} placeholder={t('github.number')}
        value={number} disabled={busy} onChange={(event) => setNumber(event.target.value)} />
      <Button type="submit" disabled={!valid || busy}>{t('github.link')}</Button>
    </form>
  ) : null;

  async function requestPull(input: PullInput) {
    let message = t('github.processed');
    const ok = await send(async () => {
      const result = await api.createPull(task, input);
      if (result.state === 'linked') message = t('github.added');
      if (result.state === 'dismissed') message = t('github.dismissed');
      if ('title' in input) {
        if (result.state === 'rejected' && result.reason) {
          message = t(`github.rejected.${result.reason}`);
          setRefused({ ...input, message });
        } else setRefused(null);
      }
    }, () => message);
    await reload();
    return ok;
  }

  const retry = refused && creation?.allowed && creation.projectVersion === refused.projectVersion && creation.base === refused.base ? refused : null;
  const form = creation && (creation.allowed || creation.requests.length) ? (
    <div className="flex flex-col gap-3">
      {retry && <Note tone="turn">{retry.message}</Note>}
      {creation.requests.map(({ head, base, at, by, number: pr, canDismiss }) => (
        <Note key={head + ':' + base} live action={editable ? (
          <div className="flex flex-col gap-2">
            <Button size="sm" disabled={busy} onClick={() => void requestPull({
              projectVersion: creation.projectVersion, head, base, checkOnly: true,
            })}>{t('github.check')}</Button>
          {canDismiss && <Button size="sm" variant="quiet" disabled={busy} onClick={async () => {
            if (await ask({ title: t('github.dismissTitle'), body: t('github.dismissBody'), action: t('github.dismiss') })) {
              await requestPull({ projectVersion: creation.projectVersion, head, base, dismiss: true });
            }
          }}>{t('github.dismiss')}</Button>}
          </div>
        ) : null}>
          <span className="wrap-anywhere">{head} → {base}{pr && ' #' + pr}{'\n'}{by.displayName}, {dateTime(at)}{'\n'}</span>
          {t('github.unknown')}
        </Note>
      ))}
      {linkForm}
    </div>
  ) : linkForm;
  const action = creation?.allowed && items.length + creation.requests.length < 10
    ? <CreatePull key={task.id + ':' + creation.projectVersion + ':' + creation.base} repository={creation.repository}
        base={creation.base} retry={retry} busy={busy} submit={(input) => requestPull({ ...input, projectVersion: creation.projectVersion })} /> : null;
  return (
    <>
    <Panel id="pulls-title" action={action} title={t('github.title')} flush={items.length > 0} footer={items.length ? form : null}>
      {!items.length ? form : (
        <Rows>
          {items.map(({ number: pr, url, checkedAt, current }) => (
            <Row key={pr} wrap title={<>
              {url ? <TextLink href={url} target="_blank" rel="noopener noreferrer">
                #{pr}{current && <> <bdi>{current.title}</bdi></>}<span className="sr-only"> {t('github.newTab')}</span>
              </TextLink> : <>#{pr}</>}
              {!current && <> {t('github.unverified')}</>}
            </>} sub={
              <span className="flex flex-wrap items-center gap-2">
                {current ? <>
                  <Tag>{t(`github.${current.state}`)}</Tag>
                  <Tag tone={current.checks === 'success' ? 'ok' : current.checks === 'failure' ? 'stop' : 'neutral'}>{t(`github.${current.checks}`)}</Tag>
                  <span title={current.head}>{t('github.commit')} {current.head.slice(0, 8)}</span>
                </> : null}
                <time dateTime={checkedAt}>{t('github.checked')} {dateTime(checkedAt)}</time>
              </span>
            }>
              {editable ? <Button size="xs" variant="quiet" disabled={busy} aria-label={t('github.unlink') + ' #' + pr}
                onClick={() => void change(pr, false)}>{t('github.unlink')}</Button> : null}
            </Row>
          ))}
        </Rows>
      )}
    </Panel>
    {inspection}
    {dialog}
    </>
  );
}

function CreatePull({ repository, base, retry, busy, submit }: {
  retry: RefusedDraft | null;
  repository: string; base: string; busy: boolean; submit(input: { head: string; base: string; title: string; body: string }): Promise<boolean>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [head, setHead] = useState(retry?.head ?? '');
  const [title, setTitle] = useState(retry?.title ?? '');
  const [body, setBody] = useState(retry?.body ?? '');
  const invalid = head !== '' && (head === base || !/^[A-Za-z0-9_./-]+$/.test(head) || head.includes('..'));
  return <>
    <Button size="sm" disabled={busy} onClick={() => setOpen(true)}>{t('github.create')}</Button>
    <Dialog open={open} title={t('github.create')} onClose={() => setOpen(false)} actions={<>
      <Button onClick={() => setOpen(false)}>{t('confirm.cancel')}</Button>
      <Button type="submit" form="pr-create" variant="primary" disabled={busy || !title.trim() || !head || invalid}>
        {t(busy ? 'github.working' : 'github.create')}
      </Button>
    </>}>
      <form id="pr-create" className="flex flex-col gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (busy || invalid || !head || !title.trim()) return;
        void submit({ head, base, title, body }).then((ok) => {
          if (ok) { setOpen(false); setHead(''); setTitle(''); setBody(''); }
        });
      }}>
        <bdi className="wrap-anywhere">{repository}</bdi>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('github.source')} htmlFor="pr-source" error={invalid ? t('reason.github.branch') : undefined}>
            <Input id="pr-source" name="head" autoComplete="off" spellCheck={false} value={head} required maxLength={200}
              aria-invalid={invalid} disabled={busy} onChange={(event) => setHead(event.target.value)} />
          </Field>
          <Field label={t('github.target')} htmlFor="pr-base">
            <Input id="pr-base" name="base" value={base} readOnly />
          </Field>
        </div>
        <Field label={t('github.prTitle')} htmlFor="pr-title">
          <Input id="pr-title" name="title" autoComplete="off" maxLength={256} value={title} required disabled={busy}
            onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t('github.body')} htmlFor="pr-body" hint={t('github.public')}>
          <Textarea id="pr-body" name="body" rows={4} maxLength={20000} value={body} disabled={busy}
            onChange={(event) => setBody(event.target.value)} />
        </Field>
      </form>
    </Dialog>
  </>;
}
