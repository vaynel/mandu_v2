import type { ProjectDashboard } from '../../lib/api.js';
import { useI18n } from '../../lib/i18n.js';
import { onLinkClick } from '../../lib/router.js';
import { Note } from '../../ui/Note.js';
import { Spotlight, SpotlightMore, SpotlightRow } from '../../ui/Spotlight.js';

type Item = ProjectDashboard['inbox']['items'][number];

/** 누르면 내 결정함에서 누른 것과 같은 화면으로 간다. */
function hrefOf(projectId: string, item: Item): string {
  if (item.kind === 'decision') return `/decisions/${item.id}`;
  if (item.kind === 'document') return `/document-requests/${item.id}`;
  return `/projects/${projectId}/tasks/${item.id}`;
}

/** 처리할 사항: 이 프로젝트에서 내가 처리할 결정 요청, 리뷰, 수정 요청, 문서 변경 요청. 없으면 한 줄로 줄인다. */
export function InboxBox({ projectId, inbox, now }: { now: number; projectId: string; inbox: ProjectDashboard['inbox'] }) {
  const { t, dateTime } = useI18n();
  if (inbox.total === 0) return <Note>{t('dashboard.inbox.none')}</Note>;
  const more = inbox.total - inbox.items.length;
  return (
    <Spotlight id="dashboard-inbox" title={t('dashboard.inbox.title', { count: inbox.total })}>
      {inbox.items.map((item, index) => (
        // 한 업무에 수정 요청이 여럿이면 같은 식별자가 겹친다.
        <SpotlightRow
          key={`${item.kind}:${item.id}:${index}`}
          kind={t(`dashboard.inbox.${item.kind}`)}
          title={item.title}
          note={item.dueAt ? t('decision.due', { at: dateTime(item.dueAt, now) }) : undefined}
          warning={item.dueAt && Date.parse(item.dueAt) <= now ? t('decision.overdue') : undefined}
          href={hrefOf(projectId, item)}
          onNavigate={onLinkClick}
        />
      ))}
      {more > 0 ? (
        <SpotlightMore href="/decisions" onNavigate={onLinkClick}>
          {t('dashboard.inbox.more', { count: more })}
        </SpotlightMore>
      ) : null}
    </Spotlight>
  );
}
