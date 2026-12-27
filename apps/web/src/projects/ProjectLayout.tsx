import type { ReactNode } from 'react';
import { LoadState } from '../feedback.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { Note } from '../ui/Note.js';
import { Page } from '../ui/Page.js';

/** 프로젝트 안의 화면에 프로젝트 정보(내 역할, 구성원, 보관 여부)를 읽어 넘긴다. */
export function ProjectScope({
  projectId,
  narrow = false,
  tight = false,
  children,
}: {
  projectId: string;
  /** 설정처럼 입력 위주인 화면은 폭을 좁힌다. */
  narrow?: boolean;
  /** 한눈에 보는 요약 화면은 아래쪽 여백을 줄인다. */
  tight?: boolean;
  children(project: ProjectDetail, reload: () => Promise<void>): ReactNode;
}) {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.project(projectId), projectId);

  if (result.state !== 'ready') {
    return (
      <Page form={narrow} tight={tight}>
        <LoadState result={result} retry={() => void reload()} />
      </Page>
    );
  }
  const project = result.data;
  return (
    <Page form={narrow} tight={tight}>
      {project.state === 'archived' ? <Note>{t('project.archived.note')}</Note> : null}
      {children(project, reload)}
    </Page>
  );
}
