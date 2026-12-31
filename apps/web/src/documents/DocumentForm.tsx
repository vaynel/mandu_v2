import { useId, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, ApiError, type DocumentContent, type DocumentDetail, type DocumentKind } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useMissingProject } from '../projects/ProjectLayout.js';
import { useLoad } from '../lib/load.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { stripHidden } from '../lib/visible.js';
import { ActionBar } from '../ui/ActionBar.js';
import { Button } from '../ui/Button.js';
import { Field } from '../ui/Field.js';
import { Input, Select, Textarea } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { useNarrow } from '../ui/screen.js';
import { ContentChanges } from './Changes.js';
import { BackToDocuments } from './Document.js';
import { documentHref, documentsHome, kindKey } from './kinds.js';

/** 서버의 한도와 같다(026). 넘은 채로 보내면 서버도 거절한다. 여기서는 적는 동안 알린다. */
export const TITLE_MAX = 120;
export const DECISION_MAX = 500;
const BODY_MAX = 20_000;
/** 서버는 글자 단위로 센다. 그림 글자를 둘로 세지 않게 한다. */
export const lengthOf = (text: string): number => Array.from(text.trim()).length;

/** 새 문서. projectId가 null이면 내 공통 규칙이다. */
export function NewDocument({ projectId }: { projectId: string | null }) {
  return (
    <>
      <BackToDocuments projectId={projectId} />
      <Form projectId={projectId} document={null} reload={null} />
    </>
  );
}

/** 있는 문서 고치기. */
export function EditDocument({ projectId, id }: { projectId: string | null; id: string }) {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.document(id), id);
  const missing = useMissingProject(projectId);
  // 편집 도중 읽기까지 거절되면 서버에서 받은 원문은 감추고 직접 고친 칸만 복사할 수 있게 한다.
  const [started, setStarted] = useState<DocumentDetail | null>(null);
  const current = result.state === 'ready' && result.data.id === id ? result.data : null;
  const data = current ?? (started?.id === id ? started : null);
  const lost = missing || (result.state === 'error' && result.error instanceof ApiError && result.error.status === 403);
  const editable = data !== null && data.canManage && !data.retired;
  if (editable && started !== data) setStarted(data);
  return (
    <>
      <BackToDocuments projectId={projectId} />
      {data === null ? (
        result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />
      ) : editable || started?.id === id ? (
        <Form key={id} projectId={projectId} document={data} reload={reload} lost={lost} />
      ) : (
        <Note>{t(data.retired ? 'wiki.retired.note' : 'wiki.readOnly')}</Note>
      )}
    </>
  );
}

function Form({ projectId, document, reload, lost = false }: { lost?: boolean; projectId: string | null; document: DocumentDetail | null; reload: (() => Promise<void>) | null }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const narrow = useNarrow();
  const ids = { kind: useId(), title: useId(), body: useId(), reason: useId() };
  const [kind, setKind] = useState<DocumentKind>(document?.kind ?? (projectId === null ? 'common' : 'rule'));
  const [title, setTitle] = useState(document?.title ?? '');
  const [body, setBody] = useState(document?.body ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // 저장이 권한 때문에 거절됐는지. 프로젝트에서 빠지면 문서를 다시 읽을 수도 없어 거절로만 안다.
  const [refused, setRefused] = useState(false);
  const blocked = lost ? 'lost' : document?.retired === true ? 'retired' : refused || document?.canManage === false ? 'lost' : null;
  // 고치기 시작할 때 읽은 문서. 그사이 바뀌었으면 무엇이 바뀌었는지 보이고, 사용자가 보고 다시 저장할 때 새 버전으로 보낸다.
  const [base, setBase] = useState<(DocumentContent & { version: number }) | null>(document);
  const [conflict, setConflict] = useState(false);
  const moved = blocked === null && conflict && document !== null && base !== null && document.version !== base.version;

  // 규칙 전체의 합계. 읽지 못해도 적을 수 있고, 한도는 서버가 다시 확인한다.
  const { result: usage } = useLoad(async () => (projectId === null ? api.commonRules() : api.documents(projectId)), projectId ?? 'common');
  const size = lengthOf(title) + lengthOf(body);
  const own = document === null || document.retired ? 0 : lengthOf(document.title) + lengthOf(document.body);
  const total = (kind === 'rule' || kind === 'common') && usage.state === 'ready' ? { used: usage.data.used - own + size, limit: usage.data.limit } : kind === 'decision' ? { used: size, limit: DECISION_MAX } : null;
  const over = (total !== null && total.used > total.limit) || lengthOf(body) > BODY_MAX;
  const titleOver = lengthOf(title) > TITLE_MAX;
  const ready = title.trim() !== '' && body.trim() !== '' && blocked === null && !over && !titleOver;

  async function save() {
    setBusy(true);
    try {
      const saved =
        document === null || base === null
          ? await (projectId === null ? api.createCommonRule({ title, body }) : api.createDocument(projectId, { kind, title, body }))
          : await api.updateDocument({ id: document.id, version: moved ? document.version : base.version }, { title, body, reason });
      toast(t(document === null ? 'wiki.added' : 'wiki.saved'));
      navigate(documentHref(projectId, saved.id));
      return;
    } catch (error) {
      // 적던 글은 그대로 둔다. 그사이 바뀌었으면 새 내용을 읽어 와 아래에 보인다.
      if (error instanceof ApiError && (error.code === 'version_conflict' || error.code === 'forbidden' || error.message === 'document.retired') && reload !== null && document !== null) {
        if (moved) setBase(document);
        setConflict(true);
        await reload();
      }
      if (error instanceof ApiError && error.code === 'forbidden') setRefused(true);
      toast(errorText(error));
    }
    setBusy(false);
  }

  // 등록할 수 있는지는 서버가 준 값으로만 정한다. 고치기는 부르는 쪽이 문서의 canManage로 정했다.
  if (document === null && usage.state === 'ready' && 'canManage' in usage.data && !usage.data.canManage) return <Note>{t('wiki.readOnly')}</Note>;

  const sizeText = lost || total === null ? null : t(kind === 'decision' ? 'wiki.size.decision' : 'wiki.size.rules', { used: total.used.toLocaleString(), limit: total.limit.toLocaleString() });
  const buttons = (
    <>
      <Button variant="primary" size={narrow ? 'lg' : 'md'} disabled={busy || !ready} onClick={() => void save()}>
        {t(document === null ? 'wiki.save.new' : moved ? 'wiki.save.over' : 'wiki.save')}
      </Button>
      <Button size={narrow ? 'lg' : 'md'} href={document === null ? documentsHome(projectId) : documentHref(projectId, document.id)} onClick={onLinkClick}>
        {t('confirm.cancel')}
      </Button>
    </>
  );
  return (
    <>
      <PageHead title={t(document !== null ? 'wiki.edit.title' : projectId === null ? 'wiki.new.common' : 'wiki.add')} />
      {blocked === null ? null : <Note tone="stop">{t(`wiki.blocked.${blocked}`)}</Note>}
      {moved ? (
        <Panel id="document-moved" title={t('wiki.moved.title')}>
          <div className="flex flex-col gap-4">
            <Note>{t('wiki.moved.note')}</Note>
            <ContentChanges before={base} after={document} />
          </div>
        </Panel>
      ) : null}
      <Panel id="document-form" title={document === null && projectId !== null ? t('wiki.form') : t(kindKey(kind))}>
        <div className="flex flex-col gap-5">
          {document === null && projectId !== null ? (
            <Field label={t('wiki.field.kind')} htmlFor={ids.kind} hint={t(`wiki.kind.${kind as 'rule' | 'decision' | 'reference'}.about`)}>
              <Select id={ids.kind} value={kind} disabled={busy} onChange={(event) => setKind(event.target.value as DocumentKind)}>
                {(['rule', 'decision', 'reference'] as const).map((item) => (
                  <option key={item} value={item}>
                    {t(kindKey(item))}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label={t('wiki.field.title')} htmlFor={ids.title} error={titleOver ? t('reason.document.title_too_long') : null}>
            <Input id={ids.title} value={lost && title === base?.title ? '' : title} readOnly={lost} disabled={busy} autoComplete="off" aria-invalid={titleOver || undefined} onChange={(event) => setTitle(stripHidden(event.target.value))} />
          </Field>
          <Field label={t('wiki.field.body')} htmlFor={ids.body} hint={over ? null : sizeText} error={over ? (sizeText === null ? t('reason.document.body_too_long') : `${sizeText}. ${t('wiki.size.over')}`) : null}>
            <Textarea id={ids.body} rows={12} value={lost && body === base?.body ? '' : body} readOnly={lost} disabled={busy} aria-invalid={over || undefined} onChange={(event) => setBody(stripHidden(event.target.value))} />
          </Field>
          {document === null ? null : (
            <Field label={t('wiki.field.reason')} htmlFor={ids.reason} hint={t('wiki.field.reason.hint')}>
              <Input id={ids.reason} value={reason} readOnly={lost} maxLength={1000} disabled={busy} autoComplete="off" onChange={(event) => setReason(stripHidden(event.target.value))} />
            </Field>
          )}
        </div>
      </Panel>
      {narrow ? (
        <ActionBar label={t('wiki.bar')}>{buttons}</ActionBar>
      ) : (
        <div className="flex flex-row-reverse gap-2" role="group" aria-label={t('wiki.bar')}>
          {buttons}
        </div>
      )}
    </>
  );
}
