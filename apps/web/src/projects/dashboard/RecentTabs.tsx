import { useState } from 'react';
import type { ProjectDashboard, RecentItem, WatchedTask } from '../../lib/api.js';
import { useI18n } from '../../lib/i18n.js';
import { onLinkClick } from '../../lib/router.js';
import { BriefRow, BriefRows } from '../../ui/Brief.js';
import { Button } from '../../ui/Button.js';
import { Tabs } from '../../ui/Tabs.js';
import { Text } from '../../ui/Text.js';

type Key = 'done' | 'decisions' | 'watch';
/** 주의에서 처음에 보이는 수. 주의할 업무만 모은 화면이 따로 없어 나머지는 여기서 편다. */
const SHOWN = 3;
const TABS_ID = 'dashboard-recent';

/** 왜 주의인지. 이유가 여럿이면 모두 적는다. */
function useReason(): (task: WatchedTask) => string {
  const { t } = useI18n();
  return ({ dueIn, onHold, waitingOn }) => {
    const due = dueIn === null ? null : dueIn < 0 ? t('task.due.late', { days: -dueIn }) : dueIn === 0 ? t('task.due.today') : dueIn === 1 ? t('dashboard.watch.tomorrow') : t('dashboard.watch.soon', { days: dueIn });
    return [due, onHold ? t('task.hold.badge') : null, waitingOn > 0 ? t('task.links.waiting', { count: waitingOn }) : null].filter((reason) => reason !== null).join(', ');
  };
}

/** 최근 완료, 최근 결정, 주의를 나눠 보는 탭. 비어 있는 탭은 없고, 모두 비었으면 그리지 않는다. */
export function RecentTabs({ projectId, summary }: { projectId: string; summary: ProjectDashboard }) {
  const { t, date } = useI18n();
  const reasonOf = useReason();
  const [picked, setPicked] = useState<Key>('done');
  const [allWatch, setAllWatch] = useState(false);
  const { recentDone, recentDecisions, watch } = summary;
  const base = `/projects/${projectId}`;
  const keys = (['done', 'decisions', 'watch'] as const).filter((key) => (key === 'done' ? recentDone : key === 'decisions' ? recentDecisions : watch.items).length > 0);
  // 다시 읽은 뒤에 고른 탭이 비었으면 첫 탭을 보인다.
  const active = keys.includes(picked) ? picked : keys[0];
  if (active === undefined) return null;

  const name = t('dashboard.tabs.all.name', { tab: t(`dashboard.tabs.${active}`) });
  const recentRows = (items: RecentItem[], path: string) => items.map((item) => <BriefRow key={item.id} href={`${base}/${path}/${item.id}`} onNavigate={onLinkClick} title={item.title} end={date(item.at)} />);
  const action =
    active === 'watch' ? (
      watch.items.length > SHOWN ? (
        <Button variant="quiet" size="sm" aria-expanded={allWatch} aria-label={allWatch ? undefined : name} onClick={() => setAllWatch((current) => !current)}>
          {t(allWatch ? 'dashboard.tabs.less' : 'dashboard.tabs.all')}
        </Button>
      ) : null
    ) : (
      <Button variant="quiet" size="sm" aria-label={name} href={active === 'done' ? `${base}/list?status=done` : `${base}/wiki`} onClick={onLinkClick}>
        {t('dashboard.tabs.all')}
      </Button>
    );

  return (
    // 위의 건수 줄은 누르는 높이만큼 비어 보이므로 좁은 화면에서는 그만큼 당긴다.
    <div className="-mt-3 min-w-0 sm:mt-0">
      <Tabs<Key> id={TABS_ID} label={t('dashboard.tabs.label')} active={active} onChange={setPicked} action={action === null ? null : <div className="-mr-2">{action}</div>} items={keys.map((key) => ({ key, label: t(`dashboard.tabs.${key}`), ...(key === 'watch' ? { count: watch.total } : {}) }))} />
      <div id={`${TABS_ID}-${active}-panel`} role="tabpanel" aria-labelledby={`${TABS_ID}-${active}`}>
        <BriefRows>
          {active === 'done'
            ? recentRows(recentDone, 'tasks')
            : active === 'decisions'
              ? recentRows(recentDecisions, 'wiki')
              : (allWatch ? watch.items : watch.items.slice(0, SHOWN)).map((task) => <BriefRow key={task.id} href={`${base}/tasks/${task.id}`} onNavigate={onLinkClick} title={task.title} end={reasonOf(task)} />)}
        </BriefRows>
        {active === 'watch' && allWatch && watch.total > watch.items.length ? <Text tone="faint">{t('dashboard.watch.shown', { shown: watch.items.length, total: watch.total })}</Text> : null}
      </div>
    </div>
  );
}
