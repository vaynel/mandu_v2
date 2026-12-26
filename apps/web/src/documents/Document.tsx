import { ChevronLeft } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { LoadState, useConfirm, useToast } from '../feedback.js';
import { api, type DocumentDetail, type DocumentVersion } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useKeptLoad, useLoad } from '../lib/load.js';
import { shapeOf, usePersonName } from '../lib/people.js';
import { onLinkClick } from '../lib/router.js';
import { Prose } from '../tasks/Prose.js';
import { ActionBar } from '../ui/ActionBar.js';
import { Button } from '../ui/Button.js';
import { Entries, Entry, Remark } from '../ui/Changes.js';
import { Dialog } from '../ui/Dialog.js';
import { Note } from '../ui/Note.js';
import { PageFacts, PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { useNarrow } from '../ui/screen.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { TextLink } from '../ui/TextLink.js';
import { ContentChanges } from './Changes.js';
import { documentHref, documentsHome, kindKey } from './kinds.js';

/** 목록으로 돌아가는 단추. 공통 규칙이면 내 설정으로 간다. */
export function BackToDocuments({ projectId }: { projectId: string | null }) {
  const { t } = useI18n();
  return (
    <div className="-ml-2 sm:ml-0">
      <Button variant="quiet" size="sm" href={documentsHome(projectId)} onClick={onLinkClick}>
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t(projectId === null ? 'account.settings' : 'nav.wiki')}
      </Button>
    </div>
  );
}

/** 문서 화면: 내용, 승인한 사람과 때, 변경 이력과 복원. 바꾸는 단추는 서버가 준 canManage로만 보인다. */
export function Document({ projectId, id }: { projectId: string | null; id: string }) {
  const { data, result, reload, keep } = useKeptLoad(() => api.document(id), id);
  return (
    <>
      <BackToDocuments projectId={projectId} />
      {data !== null ? <Shown document={data} reload={reload} keep={keep} /> : result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />}
    </>
  );
}

function Shown({ document, reload, keep }: { document: DocumentDetail; reload(): Promise<void>; keep(document: DocumentDetail): void }) {
  const { t, dateTime, date, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const narrow = useNarrow();
  const { ask, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<DocumentVersion | null>(null);
  const projectId = document.project?.id ?? null;
  const who = document.approvedBy ?? document.writtenBy;

  async function change(run: () => Promise<DocumentDetail>, done: string) {
    setBusy(true);
    try {
      keep(await run());
      setOpened(null);
      toast(done);
    } catch (error) {
      toast(errorText(error));
      await reload();
    }
    setBusy(false);
  }
  async function retire() {
    const ok = await ask({ title: t('wiki.retire.title', { title: document.title }), body: t('wiki.retire.body'), action: t('wiki.retire'), danger: true });
    if (ok) await change(() => api.retireDocument(document), t('wiki.retired.done'));
  }

  const buttons =
    document.canManage && !document.retired ? (
      <>
        <Button variant="primary" size={narrow ? 'lg' : 'md'} href={`${documentHref(projectId, document.id)}/edit`} onClick={onLinkClick}>
          {t('wiki.edit')}
        </Button>
        <Button size={narrow ? 'lg' : 'md'} disabled={busy} onClick={() => void retire()}>
          {t('wiki.retire')}
        </Button>
      </>
    ) : null;

  return (
    <>
      <div className="flex flex-col gap-2">
        <Text tone="faint" block>
          {document.project === null ? t(kindKey(document.kind)) : `${document.project.name}, ${t('nav.wiki')}, ${t(kindKey(document.kind))}`}
        </Text>
        <PageHead title={document.title} actions={buttons === null || narrow ? null : <div className="flex flex-row-reverse gap-2">{buttons}</div>} />
        <PageFacts>
          {document.retired ? <Tag tone="line">{t('wiki.retired')}</Tag> : null}
          {document.approvedBy === null ? <Tag>{t('wiki.byAi')}</Tag> : null}
          <span>
            {t(document.retired ? 'wiki.retired.by' : document.approvedBy === null ? 'wiki.written.by' : 'wiki.approved.by', {
              name: who === null ? '' : personName(who.displayName, who.kind),
              at: dateTime(document.changedAt),
            })}
          </span>
        </PageFacts>
      </div>

      {document.requests.map((request) => (
        <Note
          key={request.id}
          tone={document.canManage ? 'turn' : 'info'}
          action={
            <Button size="sm" href={`/document-requests/${request.id}`} onClick={onLinkClick}>
              {t('wiki.request.open')}
            </Button>
          }
        >
          {t('wiki.request.note', { name: request.by === null ? '' : personName(request.by.displayName, request.by.kind), what: t(`wiki.request.${request.action}`), date: date(request.at) })}
        </Note>
      ))}
      {document.retired ? <Note>{t(document.canManage ? 'wiki.retired.note.manage' : 'wiki.retired.note')}</Note> : null}

      <Panel id="document-body" title={t('wiki.field.body')}>
        <div className="flex flex-col gap-4">
          <Prose text={document.body} empty="" heading="h3" />
          {document.source === null ? null : (
            <Text tone="faint" block>
              {t('wiki.source')}{' '}
              <TextLink href={`/decisions/${document.source.id}`} onClick={onLinkClick}>
                {document.source.question}
              </TextLink>
            </Text>
          )}
        </div>
      </Panel>

      <Panel id="document-history" title={t('wiki.history')} note={t('decisions.count', { count: document.version })} flush>
        <Entries ordered>
          {document.versions.map((version) => {
            const by = version.approvedBy ?? version.writtenBy;
            const latest = version.version === document.version;
            return (
              <Entry
                key={version.version}
                tag={<Tag tone="line">{t(`wiki.change.${version.change}`)}</Tag>}
                who={by?.displayName ?? ''}
                kind={shapeOf(by?.kind)}
                extra={version.requestedBy === null ? null : t('wiki.history.requested', { name: personName(version.requestedBy.displayName, version.requestedBy.kind) })}
                at={version.at}
                time={dateTime(version.at)}
              >
                {version.reason === '' ? null : <Remark>{version.reason}</Remark>}
                {latest && !document.retired ? (
                  <Text tone="faint">{t('wiki.history.current')}</Text>
                ) : (
                  <div>
                    <Button size="sm" aria-label={t('wiki.history.open.of', { at: dateTime(version.at) })} onClick={() => setOpened(version)}>
                      {t('wiki.history.open')}
                    </Button>
                  </div>
                )}
              </Entry>
            );
          })}
        </Entries>
      </Panel>
      {buttons !== null && narrow ? <ActionBar label={t('wiki.bar')}>{buttons}</ActionBar> : null}
      {opened === null ? null : (
        <OldVersion document={document} version={opened} busy={busy} onClose={() => setOpened(null)} onRestore={() => void change(() => api.restoreDocument(document, opened.version), t('wiki.restored'))} />
      )}
      {dialog}
    </>
  );
}

/** 이전 버전의 내용과, 지금 내용에서 무엇이 달라지는지. 복원하면 그 내용이 새 버전이 된다. */
function OldVersion({ document, version, busy, onClose, onRestore }: { document: DocumentDetail; version: DocumentVersion; busy: boolean; onClose(): void; onRestore(): void }) {
  const { t, dateTime } = useI18n();
  const { result, reload } = useLoad(() => api.documentVersion(document.id, version.version), `${document.id}:${version.version}`);
  let content: ReactNode;
  if (result.state !== 'ready') content = <LoadState result={result} retry={() => void reload()} />;
  else {
    content = (
      <>
        <Text tone="text" size="base" strong block>
          {result.data.title}
        </Text>
        <Prose text={result.data.body} empty="" heading="h3" />
        <Text tone="text" strong block>
          {t('wiki.version.compare')}
        </Text>
        <ContentChanges before={document} after={result.data} />
      </>
    );
  }
  const canRestore = document.canManage && result.state === 'ready' && (document.retired || result.data.title !== document.title || result.data.body !== document.body);
  return (
    <Dialog
      open
      title={t('wiki.version.title', { at: dateTime(version.at) })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('wiki.close')}</Button>
          {canRestore ? (
            <Button variant="primary" disabled={busy} onClick={onRestore}>
              {t('wiki.restore')}
            </Button>
          ) : null}
        </>
      }
    >
      {content}
    </Dialog>
  );
}
