import { useState } from 'react';
import { agoOf, endUnknown, refreshed, toolLabel, WORK_TONE } from '../lib/activity.js';
import type { AgentWork, TaskAgentWork } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useServerClock } from '../lib/revisit.js';
import { Button } from '../ui/Button.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';

/* 업무 상세의 AI 작업: 지금 상태, 진행 상황, 작업 기록. 없으면 그리지 않는다.
   진행 상황은 AI가 쓴 글이라 꾸미지 않고 적은 그대로 글로만 보인다. */

/** 처음에 보이는 기록의 수. 나머지는 눌러서 편다. */
const LOG_SHOWN = 5;

/** "Claude, dev-host 서버의 Claude Code, 3분 전 활동"처럼 누가 어디서 무엇으로 언제 일했는지. */
export function useWorkMeta(): (work: AgentWork, now: number) => string {
  const { t, dateTime } = useI18n();
  return (work, now) => {
    const ago = agoOf(work.activeAt, now);
    const when = work.state === 'ended' ? t('work.at.ended', { at: dateTime(work.endedAt ?? work.activeAt) }) : t(endUnknown(work, now) ? 'work.at.waiting.unknown' : `work.at.${work.state}`, { ago: t(ago.key, ago.vars) });
    return t('work.meta.tool', { name: work.agent?.displayName ?? '', device: work.device ?? '', tool: toolLabel(work.tool), when });
  };
}

/** 지금 상태와 진행 상황. open은 끝나지 않은 업무인지다. 끝난 업무에는 지난 상태를 보이지 않는다. */
export function AgentWorkNow({ work, open }: { work: TaskAgentWork; open: boolean }) {
  const { t, dateTime } = useI18n();
  const meta = useWorkMeta();
  const now = useServerClock(work.now);
  const sessions = refreshed(work.sessions, now).filter((item) => open || item.state !== 'ended');
  const working = sessions.filter((item) => item.state === 'working').length;
  const { progress } = work;
  const handoff = progress && (progress.repository || progress.branch || progress.unpushed != null);
  return (
    <>
      {sessions.length === 0 ? null : (
        <Panel id="task-work-title" title={t('work.state.title')} note={working > 1 ? <Tag tone="turn">{t('work.overlap', { count: working })}</Tag> : null} flush>
          <Rows>
            {sessions.map((item) => (
              <Row
                key={item.id}
                wrap
                title={<Tag tone={WORK_TONE[item.state]}>{t(`work.state.${item.state}`)}</Tag>}
                sub={
                  <span className="flex flex-col gap-1">
                    {item.state === 'attention' || item.state === 'waiting' ? <Text tone="text">{t(endUnknown(item, now) ? 'work.guide.waiting.unknown' : `work.guide.${item.state}`, { device: item.device ?? '', tool: toolLabel(item.tool) })}</Text> : null}
                    <span>{meta(item, now)}</span>
                  </span>
                }
              />
            ))}
          </Rows>
        </Panel>
      )}
      {progress === null ? null : (
        <Panel id="task-progress-title" title={t('work.progress.title')} note={dateTime(progress.at)} flush>
          <Rows>
            {progress && handoff ? (
              <Row
                wrap
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <Text tone="faint" size="xs">{t('work.handoff')}</Text>
                    {progress.unpushed ? <Tag tone="turn">{t('work.unpushed')}</Tag> : null}
                  </span>
                }
                sub={
                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                    {progress.repository ? <Text tone="text">{t('work.repository', { name: progress.repository })}</Text> : null}
                    {progress.branch ? <Text tone="text" strong>{t('work.branch', { name: progress.branch })}</Text> : null}
                    {progress.unpushed && progress.device ? <Text>{t('work.local', { name: progress.device })}</Text> : null}
                    {progress.unpushed === false ? <Text>{t('work.pushed')}</Text> : null}
                  </span>
                }
              />
            ) : null}
            {(['done', 'remaining', 'next'] as const).map((field) => (
              <Row
                key={field}
                wrap
                title={
                  <Text tone="faint" size="xs">
                    {t(`work.progress.${field}`)}
                  </Text>
                }
                sub={
                  <span className="whitespace-pre-line">
                    <Text tone={progress[field] === '' ? 'faint' : 'text'} size="base">
                      {progress[field] === '' ? t('work.progress.empty') : progress[field]}
                    </Text>
                  </span>
                }
              />
            ))}
          </Rows>
        </Panel>
      )}
    </>
  );
}

/** 작업 기록: 시작, 이어받음, 진행 상황 기록, 종료. 최근 것부터. */
export function AgentWorkLog({ work }: { work: TaskAgentWork }) {
  const { t, dateTime } = useI18n();
  const [all, setAll] = useState(false);
  if (work.log.length === 0) return null;
  const shown = all ? work.log : work.log.slice(0, LOG_SHOWN);
  const logMeta = ({ by, device, tool, at }: TaskAgentWork['log'][number]) => {
    const name = by?.displayName ?? '';
    if (device === null) return t('decision.meta', { name, at: dateTime(at) });
    return tool === null ? t('work.meta', { name, device, when: dateTime(at) }) : t('work.meta.tool', { name, device, tool: toolLabel(tool), when: dateTime(at) });
  };
  return (
    <Panel
      id="task-work-log-title"
      title={t('work.log.title')}
      note={all && work.logTotal > work.log.length ? t('decision.list.more', { shown: work.log.length, total: work.logTotal }) : t('decisions.count', { count: work.logTotal })}
      footer={
        work.log.length <= LOG_SHOWN ? null : (
          <Button variant="quiet" aria-expanded={all} onClick={() => setAll((current) => !current)}>
            {t(all ? 'work.log.less' : 'work.log.more')}
          </Button>
        )
      }
      flush
    >
      <Rows>
        {shown.map((item, index) => (
          <Row
            key={`${item.kind}:${item.at}:${index}`}
            title={t(`work.log.${item.kind}`)}
            sub={logMeta(item)}
          />
        ))}
      </Rows>
    </Panel>
  );
}
