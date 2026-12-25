import type { AgentDecision, DecisionRequest } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { usePersonName } from '../lib/people.js';
import { onLinkClick } from '../lib/router.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { Tag, type TagTone } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';

/** 결정 요청의 상태를 나타내는 칩의 색과 말. 사람이 답할 차례만 주황이다. */
export function decisionTone(decision: Pick<DecisionRequest, 'state'>): TagTone {
  return decision.state === 'open' ? 'turn' : decision.state === 'decided' ? 'ok' : decision.state === 'clarify' ? 'neutral' : 'line';
}
export const stateKey = (decision: Pick<DecisionRequest, 'state'>): MessageKey => `decision.state.${decision.state}`;

/** 업무 상세의 결정 사항: 답을 기다리는 결정 요청과 끝난 것. 줄을 누르면 결정 화면으로 간다. */
export function TaskDecisions({ decisions, total }: { decisions: DecisionRequest[]; /** 싣지 않은 것까지 센 건수 */ total: number }) {
  const { t, dateTime } = useI18n();
  if (decisions.length === 0) return null;
  return (
    <Panel id="task-decisions-title" title={t('decision.list.title')} note={total > decisions.length ? t('decision.list.more', { shown: decisions.length, total }) : t('decisions.count', { count: total })} flush>
      <Rows>
        {decisions.map((decision) => (
          <Row
            key={decision.id}
            wrap
            href={`/decisions/${decision.id}`}
            onNavigate={onLinkClick}
            title={
              <span className="flex flex-col items-start gap-1">
                <Tag tone={decisionTone(decision)}>{t(stateKey(decision))}</Tag>
                <span>{decision.question}</span>
              </span>
            }
            sub={
              decision.answer === null ? (
                t('decision.recommend.line', { name: decision.options[decision.recommended - 1]?.name ?? '' })
              ) : (
                <span className="flex flex-col gap-1">
                  <Text tone="text">{decision.answer.text}</Text>
                  {decision.answer.comment === null ? null : <span className="whitespace-pre-line">{t('decision.comment.line', { comment: decision.answer.comment })}</span>}
                  <span>{t('decision.meta', { name: decision.answer.by?.displayName ?? '', at: dateTime(decision.answer.at) })}</span>
                </span>
              )
            }
          />
        ))}
      </Rows>
    </Panel>
  );
}

/** AI가 스스로 정한 내용과 사유. 답변이 필요 없다. */
export function AgentDecisions({ items }: { items: AgentDecision[] }) {
  const { t, dateTime } = useI18n();
  const personName = usePersonName();
  if (items.length === 0) return null;
  return (
    <Panel id="task-agent-decisions-title" title={t('decision.agent.title')} note={t('decisions.count', { count: items.length })} flush>
      <Rows>
        {items.map((item) => (
          <Row
            key={item.id}
            wrap
            title={item.content}
            sub={
              <span className="flex flex-col gap-1">
                <span className="whitespace-pre-line">{t('decision.agent.reason', { reason: item.reason })}</span>
                <span>{t('decision.meta', { name: item.by === null ? '' : personName(item.by.displayName, item.by.kind), at: dateTime(item.at) })}</span>
              </span>
            }
          />
        ))}
      </Rows>
    </Panel>
  );
}
