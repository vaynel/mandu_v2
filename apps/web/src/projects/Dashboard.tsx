import { LoadState } from '../feedback.js';
import { progressLine, refreshed, WORK_REFRESH_MS, WORK_TONE } from '../lib/activity.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useKeptLoad } from '../lib/load.js';
import { useRevisit, useServerClock } from '../lib/revisit.js';
import { onLinkClick } from '../lib/router.js';
import { useWorkMeta } from '../tasks/AgentWork.js';
import { EmptyNote } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';

/** 프로젝트의 대시보드. 지금은 AI 작업 현황만 있다. 확인이 필요한 것이 먼저이고, 끝난 것은 최근 하루만 나온다. */
export function Dashboard({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const meta = useWorkMeta();
  // 다시 읽지 못해도 앞서 읽은 현황을 그대로 둔다.
  const { data, result, reload } = useKeptLoad(() => api.projectAgentWork(project.id), project.id);
  useRevisit(() => void reload(), WORK_REFRESH_MS);
  const now = useServerClock(data?.now ?? null);

  return (
    <>
      <PageHead title={t('nav.dashboard')} />
      {data === null ? (
        result.state === 'ready' ? null : <LoadState result={result} retry={() => void reload()} />
      ) : (
        <Panel id="dashboard-work-title" title={t('work.title')} note={data.total > data.items.length ? t('decisions.more', { shown: data.items.length, total: data.total }) : t('decisions.count', { count: data.total })} flush>
          {data.items.length === 0 ? (
            <EmptyNote>{t('work.empty')}</EmptyNote>
          ) : (
            <Rows>
              {refreshed(data.items, now).map((item) => {
                const line = progressLine(item.state, item.progress);
                return (
                  <Row
                    key={item.id}
                    wrap
                    href={`/projects/${project.id}/tasks/${item.task.id}`}
                    onNavigate={onLinkClick}
                    title={
                      <span className="flex flex-col items-start gap-1">
                        <Tag tone={WORK_TONE[item.state]}>{t(`work.state.${item.state}`)}</Tag>
                        <span>{item.task.title}</span>
                      </span>
                    }
                    sub={
                      <span className="flex flex-col gap-1">
                        <Text tone={item.progress === null ? 'faint' : 'text'}>{t(line.key, line.vars)}</Text>
                        <span>{meta(item, now)}</span>
                      </span>
                    }
                  />
                );
              })}
            </Rows>
          )}
        </Panel>
      )}
    </>
  );
}
