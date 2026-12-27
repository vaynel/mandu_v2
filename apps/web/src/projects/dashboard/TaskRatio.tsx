import type { ProjectDashboard } from '../../lib/api.js';
import { useI18n } from '../../lib/i18n.js';
import { onLinkClick } from '../../lib/router.js';
import { Brief } from '../../ui/Brief.js';
import { Button } from '../../ui/Button.js';
import { Ratio, type RatioTone } from '../../ui/Ratio.js';
import { useNarrow } from '../../ui/screen.js';
import { Text } from '../../ui/Text.js';

const PARTS: Array<{ status: keyof ProjectDashboard['tasks']; tone: RatioTone }> = [
  { status: 'done', tone: 'inverse' },
  { status: 'review', tone: 'turn' },
  { status: 'active', tone: 'ok' },
  { status: 'todo', tone: 'line' },
];

/** 업무: 상태의 비율과 건수. 칸반처럼 상위 업무만 센다. 누르면 좁은 화면에서는 칸반의 그 상태로, 넓은 화면에서는 그 상태만 거른 목록으로 간다. */
export function TaskRatio({ projectId, tasks }: { projectId: string; tasks: ProjectDashboard['tasks'] }) {
  const { t } = useI18n();
  const narrow = useNarrow();
  const base = `/projects/${projectId}`;
  const total = tasks.done + tasks.review + tasks.active + tasks.todo;
  return (
    <Brief id="dashboard-tasks" title={t('dashboard.tasks.title')} note={total === 0 ? undefined : t('dashboard.tasks.total', { count: total })}>
      {total === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <Text>{t('dashboard.tasks.none')}</Text>
          <div className="-mr-2">
            <Button variant="quiet" size="sm" href={base} onClick={onLinkClick}>
              {t('dashboard.tasks.open')}
            </Button>
          </div>
        </div>
      ) : (
        <Ratio
          label={t('dashboard.tasks.bar', { total, ...tasks })}
          onNavigate={onLinkClick}
          parts={PARTS.map(({ status, tone }) => ({ key: status, tone, name: t(`dashboard.tasks.${status}`), value: tasks[status], href: narrow ? `${base}?col=${status}` : `${base}/list?status=${status}` }))}
        />
      )}
    </Brief>
  );
}
