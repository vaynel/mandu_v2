import type { ReactNode } from 'react';
import { LoadState, useLoad } from '../components.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';

/** 프로젝트 안의 화면에 프로젝트 정보(내 역할, 구성원, 보관 여부)를 읽어 넘긴다. */
export function ProjectScope({
  projectId,
  narrow = false,
  children,
}: {
  projectId: string;
  /** 설정처럼 입력 위주인 화면은 폭을 좁힌다. */
  narrow?: boolean;
  children(project: ProjectDetail, reload: () => Promise<void>): ReactNode;
}) {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.project(projectId), projectId);
  const page = narrow ? 'page page--form' : 'page';

  if (result.state !== 'ready') {
    return (
      <div className={page}>
        <LoadState result={result} retry={() => void reload()} />
      </div>
    );
  }
  const project = result.data;
  return (
    <div className={page}>
      {project.state === 'archived' ? (
        <p className="infonote" role="note">
          {t('project.archived.note')}
        </p>
      ) : null}
      {children(project, reload)}
    </div>
  );
}
