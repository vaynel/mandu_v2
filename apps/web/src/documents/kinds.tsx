import type { DocumentKind, DocumentRequestSummary, DocumentSummary } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { usePersonName } from '../lib/people.js';
import { onLinkClick } from '../lib/router.js';
import { Row } from '../ui/Rows.js';
import { Tag } from '../ui/Tag.js';

export const kindKey = (kind: DocumentKind): MessageKey => `wiki.kind.${kind}`;

/** 문서의 주소. 공통 규칙은 내 설정 아래에, 프로젝트 문서는 그 프로젝트의 Wiki 아래에 있다. */
export const documentsHome = (projectId: string | null): string => (projectId === null ? '/settings' : `/projects/${projectId}/wiki`);
export const documentHref = (projectId: string | null, id: string): string => (projectId === null ? `/settings/rules/${id}` : `/projects/${projectId}/wiki/${id}`);
export const newDocumentHref = (projectId: string | null): string => (projectId === null ? '/settings/rules/new' : `/projects/${projectId}/wiki/new`);

/** 목록의 한 줄: 제목과 표시, 승인한 사람(없으면 쓴 AI)과 바뀐 날. */
export function DocumentRow({ document, projectId }: { document: DocumentSummary; projectId: string | null }) {
  const { t, date } = useI18n();
  const personName = usePersonName();
  const who = document.approvedBy ?? document.writtenBy;
  return (
    <Row
      wrap
      href={documentHref(projectId, document.id)}
      onNavigate={onLinkClick}
      title={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{document.title}</span>
          {document.retired ? <Tag tone="line">{t(kindKey(document.kind))}</Tag> : null}
          {document.approvedBy === null ? <Tag>{t('wiki.byAi')}</Tag> : null}
          {document.openRequests > 0 ? <Tag tone="turn">{t('wiki.requests.count', { count: document.openRequests })}</Tag> : null}
        </span>
      }
      sub={t('wiki.meta', { name: who === null ? '' : personName(who.displayName, who.kind), date: date(document.changedAt) })}
    />
  );
}

/** AI의 변경 요청 한 줄. 누르면 비교 화면으로 간다. where는 어느 프로젝트의 것인지다(내 결정함에서만). */
export function DocumentRequestRow({ request, where }: { request: DocumentRequestSummary; where?: string }) {
  const { t, dateTime } = useI18n();
  const personName = usePersonName();
  return (
    <Row
      wrap
      href={`/document-requests/${request.id}`}
      onNavigate={onLinkClick}
      title={request.title}
      sub={
        <span className="flex flex-col gap-1">
          {where === undefined ? null : <span>{where}</span>}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Tag tone={request.stale ? 'stop' : 'turn'}>{t(request.stale ? 'wiki.request.stale' : `wiki.request.${request.action}`)}</Tag>
            <span>{t('wiki.request.line', { kind: t(kindKey(request.kind)), name: request.by === null ? '' : personName(request.by.displayName, request.by.kind), at: dateTime(request.at) })}</span>
          </span>
        </span>
      }
    />
  );
}
