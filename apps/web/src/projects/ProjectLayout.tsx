import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { initial, LoadState, useLoad } from '../components.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';

/** 프로젝트 안의 화면이 함께 쓰는 틀: 이름, 내 역할, 업무와 구성원 사이의 이동. */
export function ProjectLayout({
  projectId,
  tab,
  children,
}: {
  projectId: string;
  tab: 'tasks' | 'members';
  children(project: ProjectDetail, reload: () => Promise<void>): ReactNode;
}) {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.project(projectId), projectId);

  const back = (
    <p className="backlink">
      <a href="/" onClick={onLinkClick}>
        <ChevronLeft className="ic" aria-hidden="true" />
        {t('project.back')}
      </a>
    </p>
  );
  if (result.state !== 'ready') {
    return (
      <>
        {back}
        <LoadState result={result} retry={() => void reload()} />
      </>
    );
  }
  const project = result.data;

  return (
    <>
      {back}
      <div className="pagehead">
        <span className="switcher__glyph switcher__glyph--lg" aria-hidden="true">
          {initial(project.name)}
        </span>
        <h1>{project.name}</h1>
        <span className="tag">{t(`role.${project.role}` as MessageKey)}</span>
        {project.state === 'archived' ? <span className="tag tag--line">{t('projects.archived')}</span> : null}
        <nav className="seg pagehead__tabs" aria-label={t('project.tab.label')}>
          <a href={`/projects/${project.id}`} onClick={onLinkClick} aria-current={tab === 'tasks' ? 'page' : undefined}>
            {t('project.tab.tasks')}
          </a>
          <a href={`/projects/${project.id}/members`} onClick={onLinkClick} aria-current={tab === 'members' ? 'page' : undefined}>
            {t('project.tab.members')}
          </a>
        </nav>
      </div>
      {project.state === 'archived' ? (
        <p className="infonote" role="note">
          {t('project.archived.note')}
        </p>
      ) : null}
      {children(project, reload)}
    </>
  );
}
