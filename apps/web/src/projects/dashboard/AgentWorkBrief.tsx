import { useState } from 'react';
import { agoOf, endUnknown, progressLine, refreshed, toolLabel, WORK_TONE } from '../../lib/activity.js';
import type { ProjectAgentWork } from '../../lib/api.js';
import { useI18n } from '../../lib/i18n.js';
import type { MessageKey } from '../../lib/messages.js';
import { onLinkClick } from '../../lib/router.js';
import { Brief, BriefRow, BriefRows } from '../../ui/Brief.js';
import { Button } from '../../ui/Button.js';

/** 처음에 보이는 수. 나머지는 눌러서 편다. */
const SHOWN = 3;

/** 두 줄에 들어가게 줄인 말. 없는 것은 원래 말을 쓴다. */
const SHORT: Partial<Record<MessageKey, MessageKey>> = { 'work.line.next': 'dashboard.work.next', 'work.line.remaining': 'dashboard.work.remaining' };

/** AI 작업: 한 건에 두 줄. 업무와 지난 시간, 상태와 다음 작업과 도구. 확인 필요가 먼저다. 서버와 AI의 이름은 업무 상세에 있다. */
export function AgentWorkBrief({ projectId, work, now }: { projectId: string; work: ProjectAgentWork; now: number }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const items = refreshed(work.items, now);
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <Brief id="dashboard-work" title={t('work.title')} note={all && work.total > items.length ? t('dashboard.watch.shown', { shown: items.length, total: work.total }) : undefined}>
      <BriefRows line>
        {shown.map((item) => {
          const ago = agoOf(item.state === 'ended' ? (item.endedAt ?? item.activeAt) : item.activeAt, now);
          const line = progressLine(item.state, item.progress);
          const state = t(`work.state.${item.state}`);
          return (
            <BriefRow
              key={item.id}
              href={`/projects/${projectId}/tasks/${item.task.id}`}
              onNavigate={onLinkClick}
              title={item.task.title}
              end={t(ago.key, ago.vars)}
              state={{
                tone: WORK_TONE[item.state],
                name: endUnknown(item, now) ? t('dashboard.work.unknown', { state }) : state,
                detail: t(SHORT[line.key] ?? line.key, line.vars),
                source: toolLabel(item.tool),
              }}
            />
          );
        })}
      </BriefRows>
      {items.length > SHOWN ? (
        <div className="-ml-2">
          <Button variant="quiet" size="sm" aria-expanded={all} onClick={() => setAll((current) => !current)}>
            {all ? t('dashboard.tabs.less') : t('dashboard.work.more', { count: work.total - SHOWN })}
          </Button>
        </div>
      ) : null}
    </Brief>
  );
}
