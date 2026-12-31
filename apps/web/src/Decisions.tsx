import { DecisionDue } from './DecisionDue.js';
import { DocumentRequestRow } from './documents/kinds.js';
import { LoadState } from './feedback.js';
import { api, type Decisions as Inbox, type DecisionGroup, type DecisionItem } from './lib/api.js';
import { useI18n } from './lib/i18n.js';
import { useRevisit, useServerClock } from './lib/revisit.js';
import { useLoad } from './lib/load.js';
import { usePersonName } from './lib/people.js';
import { onLinkClick } from './lib/router.js';
import { useStepName } from './tasks/steps.js';
import { EmptyNote, Note } from './ui/Note.js';
import { Page } from './ui/Page.js';
import { PageHead } from './ui/PageHead.js';
import { Panel } from './ui/Panel.js';
import { Glyph, Row, Rows } from './ui/Rows.js';
import { Tag } from './ui/Tag.js';

type Kind = 'review' | 'request' | 'sent';

/**
 * 내 결정함: 내 답변을 기다리는 AI의 결정 요청, 내 승인을 기다리는 문서 변경 요청, 내 리뷰를 기다리는 업무(내가 넘겼거나 내가 책임자인 것은 빼고), 내 승인을 기다리는 수정 요청, 내가 올려 답을 기다리는 요청을
 * 참여 중인 모든 프로젝트에서 모아 보인다. 결정 요청의 줄을 누르면 결정 화면으로, 다른 줄을 누르면 그 업무로 간다.
 * 업무 상세는 내가 처리할 수정 요청이 있으면 그 탭을, 리뷰 단계이면 작업 결과 탭을 먼저 연다.
 */
export function Decisions() {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.decisions(), 'decisions');

  useRevisit(() => void reload(), 30_000);
  const now = useServerClock(result.state === 'ready' ? result.data.now : null);
  if (result.state !== 'ready') {
    return (
      <Page form>
        <PageHead title={t('nav.decisions')} />
        <LoadState result={result} retry={() => void reload()} />
      </Page>
    );
  }
  const { decision, deferred, document, review, request, sent } = result.data;
  // 처리할 것의 개수. 위쪽 줄의 숫자와 같은 뜻이다. 내가 올린 요청은 세지 않는다.
  const waiting = decision.total + deferred.total + document.total + review.total + request.total;

  return (
    <Page form>
      <PageHead title={t('nav.decisions')}>{waiting > 0 ? <Tag tone="turn">{t('decisions.count', { count: waiting })}</Tag> : null}</PageHead>
      {waiting === 0 ? (
        <EmptyNote>
          {t('decisions.none')}. {t('decisions.about')}. {t('decisions.own')}
        </EmptyNote>
      ) : null}
      <DecisionRequests group={decision} now={now} />
      <DecisionRequests group={deferred} now={now} later />
      <DocumentRequests group={document} />
      <Group kind="review" group={review} />
      <Group kind="request" group={request} />
      <Group kind="sent" group={sent} />
      {/* 처리할 것이 있을 때도, 내 리뷰가 왜 여기에 없는지는 알 수 있게 한다. */}
      {waiting > 0 ? <Note>{t('decisions.own')}</Note> : null}
    </Page>
  );
}

/** AI의 결정 요청. 미룬 요청도 따로 기한순으로 보여 준다. 비어 있으면 그리지 않는다. */
function DecisionRequests({ group, now, later = false }: { group: Inbox['decision']; now: number; later?: boolean }) {
  const { t, dateTime } = useI18n();
  const personName = usePersonName();
  if (group.items.length === 0) return null;
  return (
    <Panel id={later ? 'decisions-deferred' : 'decisions-decision'} title={t(later ? 'decisions.deferred.title' : 'decisions.decision.title')} note={group.total > group.items.length ? t('decisions.due.more', { shown: group.items.length, total: group.total }) : t('decisions.count', { count: group.total })} flush>
      <Rows>
        {group.items.map((item) => (
          <Row
            key={item.id}
            wrap
            href={`/decisions/${item.id}`}
            onNavigate={onLinkClick}
            title={item.question}
            sub={
              <span className="flex flex-col gap-1">
                <span>{t('decision.recommend.line', { name: item.recommended })}</span>
                <span>
                  {item.project.name}, {item.task.title}
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <DecisionDue dueAt={item.dueAt} now={now} />
                  <Tag tone={item.blocking ? 'turn' : 'neutral'}>{t(item.blocking ? 'decision.blocking' : 'decision.notBlocking')}</Tag>
                  <span>{t('decision.meta', { name: item.by === null ? '' : personName(item.by.displayName, item.by.kind), at: dateTime(item.at) })}</span>
                </span>
              </span>
            }
          />
        ))}
      </Rows>
    </Panel>
  );
}

/** AI의 문서 변경 요청. 줄을 누르면 변경 전후를 비교하는 화면으로 간다. 비어 있으면 그리지 않는다. */
function DocumentRequests({ group }: { group: Inbox['document'] }) {
  const { t } = useI18n();
  if (group.items.length === 0) return null;
  return (
    <Panel id="decisions-document" title={t('decisions.document.title')} note={group.total > group.items.length ? t('decisions.more', { shown: group.items.length, total: group.total }) : t('decisions.count', { count: group.total })} flush>
      <Rows>
        {group.items.map((item) => (
          <DocumentRequestRow key={item.id} request={item} where={item.project?.name ?? t('wiki.common.where')} />
        ))}
      </Rows>
    </Panel>
  );
}

/** 한 묶음. 오래 기다린 것이 위에 온다. 비어 있으면 그리지 않는다. */
function Group({ kind, group }: { kind: Kind; group: DecisionGroup }) {
  const { t } = useI18n();
  if (group.items.length === 0) return null;
  const note =
    group.total > group.items.length
      ? t('decisions.more', { shown: group.items.length, total: group.total })
      : // 내가 올린 요청은 위쪽 줄의 개수에 들어가지 않는다는 것을 묶음의 머리에서 알린다.
        t(kind === 'sent' ? 'decisions.sent.note' : 'decisions.count', { count: group.total });
  return (
    <Panel id={`decisions-${kind}`} title={t(`decisions.${kind}.title`)} note={note} flush>
      <Rows>
        {group.items.map((item) => (
          <Line key={item.id} kind={kind} item={item} />
        ))}
      </Rows>
    </Panel>
  );
}

function Line({ kind, item }: { kind: Kind; item: DecisionItem }) {
  const { t, dateTime } = useI18n();
  const personName = usePersonName();
  const stepName = useStepName();
  const at = dateTime(item.at);
  const where = item.task.parentTitle === null ? t('decisions.in', { project: item.project.name }) : t('decisions.in.sub', { project: item.project.name, parent: item.task.parentTitle });
  const when =
    kind === 'sent'
      ? item.owner === null
        ? t('decisions.sent.at', { at })
        : t('decisions.sent.owner', { at, name: personName(item.owner.displayName, item.owner.kind) })
      : item.by === null
        ? t(`decisions.${kind}.at`, { at })
        : t(`decisions.${kind}.by`, { at, name: personName(item.by.displayName, item.by.kind) });
  return (
    <Row
      href={`/projects/${item.project.id}/tasks/${item.task.id}`}
      onNavigate={onLinkClick}
      lead={<Glyph name={item.project.name} />}
      title={item.task.title}
      sub={`${where}. ${when}`}
    >
      {/* 리뷰는 어느 판단 단계인지(코드 리뷰, 문서 리뷰, 최종 승인)를 함께 보인다. */}
      {kind === 'review' && item.step !== null ? <Tag tone="turn">{stepName(item.step)}</Tag> : null}
    </Row>
  );
}
