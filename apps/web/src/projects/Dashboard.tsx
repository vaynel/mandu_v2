import { LoadState } from '../feedback.js';
import { WORK_REFRESH_MS } from '../lib/activity.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import { useKeptLoad } from '../lib/load.js';
import { useRevisit, useServerClock } from '../lib/revisit.js';
import { Note } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { AgentWorkBrief } from './dashboard/AgentWorkBrief.js';
import { InboxBox } from './dashboard/InboxBox.js';
import { RecentTabs } from './dashboard/RecentTabs.js';
import { TaskRatio } from './dashboard/TaskRatio.js';

/**
 * 프로젝트의 대시보드. 휴대전화의 한 화면에 거의 들어오게 줄인 요약이다: 처리할 사항, AI 작업, 업무의 비율, 최근 완료와 결정과 주의.
 * 항목마다 dashboard 폴더의 파일 하나이며 서로 알지 못한다. 요약과 AI 작업 현황은 따로 읽어, 한쪽을 읽지 못해도 다른 쪽은 보인다.
 */
export function Dashboard({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  // 다시 읽지 못해도 앞서 읽은 것을 그대로 둔다.
  const summary = useKeptLoad(() => api.projectDashboard(project.id), project.id);
  const work = useKeptLoad(() => api.projectAgentWork(project.id), project.id);
  useRevisit(() => {
    void summary.reload();
    void work.reload();
    // 위쪽 줄의 결정함 개수도 함께 다시 읽는다. 켜 둔 화면에서 처리할 사항의 건수와 어긋나지 않게 한다.
    decisionsChanged();
  }, WORK_REFRESH_MS);
  const now = useServerClock(work.data?.now ?? null);

  const settled = [summary, work].every(({ data, result }) => data !== null || result.state === 'error');
  // 먼저 온 것부터 그리면 읽던 자리가 밀리므로, 처음에는 둘 다 끝난 뒤에 그린다.
  if (!settled) {
    return (
      <>
        <PageHead title={t('nav.dashboard')} silent />
        <Note live>{t('app.loading')}</Note>
      </>
    );
  }
  const failed = ({ result, reload }: typeof summary | typeof work) => (result.state === 'error' ? <LoadState result={result} retry={() => void reload()} /> : null);
  const agents = work.data === null ? failed(work) : work.data.items.length === 0 ? null : <AgentWorkBrief projectId={project.id} work={work.data} now={now} />;

  return (
    <>
      <PageHead title={t('nav.dashboard')} silent />
      {summary.data === null ? (
        <>
          {failed(summary)}
          {agents}
        </>
      ) : (
        <>
          <InboxBox projectId={project.id} inbox={summary.data.inbox} now={now} />
          {agents === null ? (
            <TaskRatio projectId={project.id} tasks={summary.data.tasks} />
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-10">
              {agents}
              <TaskRatio projectId={project.id} tasks={summary.data.tasks} />
            </div>
          )}
          <RecentTabs projectId={project.id} summary={summary.data} />
        </>
      )}
    </>
  );
}
