import { InspectionPanel } from './Inspections.js';
import { useState } from 'react';
import { api, type TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { useRevisit } from '../lib/revisit.js';
import { Button } from '../ui/Button.js';
import { Input } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { TextLink } from '../ui/TextLink.js';
import { Tag } from '../ui/Tag.js';

export function PullRequests({ task, busy, change, send, reviewerId }: {
  reviewerId: string;
  send(run: () => Promise<unknown>, done: string): Promise<boolean>;
  task: TaskDetail; busy: boolean; change(number: number, link: boolean): Promise<boolean>;
}) {
  const { t, dateTime } = useI18n();
  const [number, setNumber] = useState('');
  const { result, reload } = useLoad(() => api.pulls(task.id), task.id + ':' + task.version);
  useRevisit(() => void reload(), result.state === 'ready' && result.data === null ? undefined : 30_000);
  if (result.state === 'error') return <Note>{t('github.unverified')}</Note>;
  if (result.state !== 'ready') return null;
  const inspection = <InspectionPanel reviewerId={reviewerId} key={task.version} task={task} busy={busy} send={send} refresh={reload} pulls={result.data} />;
  if (!result.data) return inspection;
  const { items, editable } = result.data;
  if (!editable && !items.length) return inspection;
  const valid = /^[1-9][0-9]{0,9}$/.test(number) && Number(number) <= 2147483647;
  const form = editable ? (
    <form className="flex items-center gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (valid && !busy) void change(Number(number), true).then((ok) => { if (ok) setNumber(''); });
    }}>
      <Input name="pr" autoComplete="off" inputMode="numeric" maxLength={10} aria-label={t('github.number')} placeholder={t('github.number')}
        value={number} disabled={busy} onChange={(event) => setNumber(event.target.value)} />
      <Button type="submit" disabled={!valid || busy}>{t('github.link')}</Button>
    </form>
  ) : null;

  return (
    <>
    <Panel id="pulls-title" title={t('github.title')} flush={items.length > 0} footer={items.length ? form : null}>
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
    </>
  );
}
