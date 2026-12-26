import { LoadState } from '../feedback.js';
import { api, type DocumentList, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { onLinkClick } from '../lib/router.js';
import { ActionBar } from '../ui/ActionBar.js';
import { Button } from '../ui/Button.js';
import { EmptyNote } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Rows } from '../ui/Rows.js';
import { useNarrow } from '../ui/screen.js';
import { DocumentRequestRow, DocumentRow, newDocumentHref } from './kinds.js';

/** 프로젝트의 Wiki: 작업 규칙, 결정 기록, 참고 문서를 종류마다 한 묶음으로 보인다. 등록은 소유자와 팀장만 한다(서버의 canManage). */
export function Wiki({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const narrow = useNarrow();
  const { result, reload } = useLoad(() => api.documents(project.id), project.id);
  if (result.state !== 'ready') {
    return (
      <>
        <PageHead title={t('nav.wiki')} />
        <LoadState result={result} retry={() => void reload()} />
      </>
    );
  }
  const documents = result.data;
  // 있는 문서의 변경 요청은 그 문서의 줄에 표시한다. 새 문서의 요청은 아직 줄이 없어 따로 모은다.
  const created = documents.requests.filter((request) => request.action === 'create');
  const add = (
    <Button variant="primary" size={narrow ? 'lg' : 'md'} href={newDocumentHref(project.id)} onClick={onLinkClick}>
      {t('wiki.add')}
    </Button>
  );
  return (
    <>
      <PageHead title={t('nav.wiki')} actions={documents.canManage && !narrow ? add : null} />
      {created.length === 0 ? null : (
        <Panel id="wiki-requests" title={t('wiki.requests.title')} note={t('decisions.count', { count: created.length })} flush>
          <Rows>
            {created.map((request) => (
              <DocumentRequestRow key={request.id} request={request} />
            ))}
          </Rows>
        </Panel>
      )}
      <Group kind="rule" documents={documents} projectId={project.id} />
      <Group kind="decision" documents={documents} projectId={project.id} />
      <Group kind="reference" documents={documents} projectId={project.id} />
      {documents.retired.total === 0 ? null : <Group kind="retired" documents={documents} projectId={project.id} />}
      {documents.canManage && narrow ? <ActionBar label={t('wiki.bar')}>{add}</ActionBar> : null}
    </>
  );
}

function Group({ kind, documents, projectId }: { kind: 'rule' | 'decision' | 'reference' | 'retired'; documents: DocumentList; projectId: string }) {
  const { t } = useI18n();
  const { total, items } = documents[kind];
  return (
    <Panel id={`wiki-${kind}`} title={t(`wiki.kind.${kind}`)} note={total > items.length ? t('wiki.more', { shown: items.length, total }) : t('decisions.count', { count: total })} flush>
      {items.length === 0 ? (
        <EmptyNote>{t(`wiki.kind.${kind}.about`)}</EmptyNote>
      ) : (
        <Rows>
          {items.map((document) => (
            <DocumentRow key={document.id} document={document} projectId={projectId} />
          ))}
        </Rows>
      )}
    </Panel>
  );
}
