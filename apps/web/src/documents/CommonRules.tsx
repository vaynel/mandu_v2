import { LoadState } from '../feedback.js';
import { api, type Me } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { onLinkClick } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { EmptyNote } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Rows } from '../ui/Rows.js';
import { DocumentRequestRow, DocumentRow, newDocumentHref } from './kinds.js';

/** 내 설정의 공통 규칙: 내가 책임지는 AI에게 모든 프로젝트에서 적용된다. 나만 보고 바꾼다. AI 팀원 계정에는 보이지 않는다. */
export function CommonRules({ me }: { me: Me }) {
  const { t } = useI18n();
  const isPerson = me.kind === 'human';
  const { result, reload } = useLoad(async () => (isPerson ? api.commonRules() : null), me.id);
  if (!isPerson) return null;
  const add = (
    <Button size="sm" href={newDocumentHref(null)} onClick={onLinkClick}>
      {t('wiki.common.add')}
    </Button>
  );
  if (result.state !== 'ready' || result.data === null) {
    return (
      <Panel id="settings-common-rules" title={t('wiki.kind.common')}>
        {result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />}
      </Panel>
    );
  }
  const { items, requests, used, limit } = result.data;
  const created = requests.filter((request) => request.action === 'create');
  return (
    <Panel id="settings-common-rules" title={t('wiki.kind.common')} note={items.length === 0 ? null : t('wiki.size.short', { used: used.toLocaleString(), limit: limit.toLocaleString() })} action={add} flush>
      {items.length === 0 && created.length === 0 ? (
        <EmptyNote>{t('wiki.kind.common.about')}</EmptyNote>
      ) : (
        <Rows>
          {created.map((request) => (
            <DocumentRequestRow key={request.id} request={request} />
          ))}
          {items.map((document) => (
            <DocumentRow key={document.id} document={document} projectId={null} />
          ))}
        </Rows>
      )}
    </Panel>
  );
}
