import { ChevronLeft } from 'lucide-react';
import { useId, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, type DocumentRequestDetail } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import { useKeptLoad } from '../lib/load.js';
import { usePersonName } from '../lib/people.js';
import { onLinkClick } from '../lib/router.js';
import { stripHidden } from '../lib/visible.js';
import { useMissingProject } from '../projects/ProjectLayout.js';
import { ActionBar } from '../ui/ActionBar.js';
import { Button } from '../ui/Button.js';
import { Remark } from '../ui/Changes.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { Textarea } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Page } from '../ui/Page.js';
import { PageFacts, PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { useNarrow } from '../ui/screen.js';
import { Tag, type TagTone } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { TextLink } from '../ui/TextLink.js';
import { ContentChanges } from './Changes.js';
import { documentHref, kindKey } from './kinds.js';

const STATE_TONE: Record<DocumentRequestDetail['state'], TagTone> = { open: 'turn', approved: 'ok', rejected: 'stop', withdrawn: 'line' };

/** 변경 요청의 비교 화면: 사유, 바뀌는 곳, 적용 범위를 읽고 승인하거나 반려한다. 결정할 수 없는 구성원에게는 읽는 화면이다. */
export function DocumentRequest({ id }: { id: string }) {
  const { t } = useI18n();
  const { data, result, reload, keep } = useKeptLoad(() => api.documentRequest(id), id);
  if (useMissingProject(data?.project?.id)) return <Page form><Note tone="stop">{t('error.forbidden')}</Note></Page>;
  return (
    <Page form>
      <div className="-ml-2 sm:ml-0">
        <Button variant="quiet" size="sm" href="/decisions" onClick={onLinkClick}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('nav.decisions')}
        </Button>
      </div>
      {data !== null ? <Shown key={id} request={data} reload={reload} keep={keep} /> : result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />}
    </Page>
  );
}

function Shown({ request, reload, keep }: { request: DocumentRequestDetail; reload(): Promise<void>; keep(request: DocumentRequestDetail): void }) {
  const { t, dateTime, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const narrow = useNarrow();
  const noteId = useId();
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const projectId = request.project?.id ?? null;

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      keep(await (approve ? api.approveDocumentRequest(request.id) : api.rejectDocumentRequest(request.id, note)));
      setRejecting(false);
      setNote('');
      toast(t(approve ? 'wiki.request.approved' : 'wiki.request.rejected'));
    } catch (error) {
      // 반려 사유로 적던 글과 창은 그대로 둔다.
      toast(errorText(error));
      await reload();
    }
    decisionsChanged();
    setBusy(false);
  }

  const buttons = request.canDecide ? (
    <>
      <Button variant="primary" size={narrow ? 'lg' : 'md'} disabled={busy || request.stale} onClick={() => void decide(true)}>
        {t('wiki.request.approve')}
      </Button>
      <Button size={narrow ? 'lg' : 'md'} disabled={busy} onClick={() => setRejecting(true)}>
        {t('wiki.request.reject')}
      </Button>
    </>
  ) : null;

  return (
    <>
      <div className="flex flex-col gap-2">
        <Text tone="faint" block>
          {request.project === null ? null : `${request.project.name}, ${t('nav.wiki')}, `}
          {request.documentId === null ? (
            t(kindKey(request.kind))
          ) : (
            <>
              {t(kindKey(request.kind))},{' '}
              <TextLink href={documentHref(projectId, request.documentId)} onClick={onLinkClick}>
                {t('wiki.request.document')}
              </TextLink>
            </>
          )}
        </Text>
        <PageHead title={request.title} />
        <PageFacts>
          <Tag tone={request.state === 'open' ? 'turn' : 'neutral'}>{t(`wiki.request.${request.action}`)}</Tag>
          {request.state === 'open' ? null : <Tag tone={STATE_TONE[request.state]}>{t(`wiki.request.state.${request.state}`)}</Tag>}
          <span>{t('decision.meta', { name: request.by === null ? '' : personName(request.by.displayName, request.by.kind), at: dateTime(request.at) })}</span>
        </PageFacts>
      </div>

      {request.stale ? <Note tone="stop" standing>{t(request.canDecide ? 'wiki.request.stale.note' : 'wiki.request.stale.others')}</Note> : null}
      {request.state === 'open' && !request.canDecide ? <Note>{t('wiki.request.others')}</Note> : null}
      {request.state === 'withdrawn' ? <Note>{t('wiki.request.withdrawn.note')}</Note> : null}
      {request.decidedBy === null || request.decidedAt === null ? null : (
        <Panel id="request-decided" title={t(`wiki.request.state.${request.state}`)}>
          <div className="flex flex-col gap-2">
            {request.note === null ? null : <Remark by={t('wiki.request.note.label')}>{request.note}</Remark>}
            <Text tone="faint" size="xs" block>
              {t('decision.meta', { name: request.decidedBy.displayName, at: dateTime(request.decidedAt) })}
            </Text>
          </div>
        </Panel>
      )}

      <Panel id="request-reason" title={t('wiki.request.reason')}>
        <Remark>{request.reason}</Remark>
      </Panel>
      <Panel id="request-changes" title={t(`wiki.request.changes.${request.action}`)}>
        <ContentChanges before={request.base} after={request.proposed} />
      </Panel>
      <Panel id="request-scope" title={t('wiki.request.scope')}>
        <Text tone="text" size="base" block>
          {t(request.action === 'retire' ? 'wiki.scope.retire' : `wiki.scope.${request.kind}`)}
        </Text>
      </Panel>

      {buttons === null ? null : narrow ? (
        <ActionBar label={t('decision.bar')}>{buttons}</ActionBar>
      ) : (
        <div className="flex flex-row-reverse gap-2" role="group" aria-label={t('decision.bar')}>
          {buttons}
        </div>
      )}
      {rejecting ? (
        <Dialog
          open
          title={t('wiki.reject.title')}
          onClose={() => setRejecting(false)}
          actions={
            <>
              <Button onClick={() => setRejecting(false)}>{t('confirm.cancel')}</Button>
              <Button variant="primary" disabled={busy || !request.canDecide || note.trim() === ''} onClick={() => void decide(false)}>
                {t('wiki.request.reject')}
              </Button>
            </>
          }
        >
          {request.canDecide ? null : <Note tone="stop">{t('wiki.reject.closed')}</Note>}
          <Field label={t('wiki.request.note.label')} htmlFor={noteId} hint={t('wiki.reject.hint')}>
            <Textarea id={noteId} value={note} maxLength={1000} autoFocus disabled={busy} onChange={(event) => setNote(stripHidden(event.target.value))} />
          </Field>
        </Dialog>
      ) : null}
    </>
  );
}
