import { createContext, type ReactNode, useContext } from 'react';
import { LoadState } from '../feedback.js';
import { api, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { Note } from '../ui/Note.js';
import { Page } from '../ui/Page.js';

export const KnownProjects = createContext<ReadonlySet<string> | null>(null);

export function useMissingProject(id: string | null | undefined) {
  const known = useContext(KnownProjects);
  return id != null && known !== null && !known.has(id);
}

/** 프로젝트 안의 화면에 프로젝트 정보(내 역할, 구성원, 보관 여부)를 읽어 넘긴다. */
interface ScopeProps {
  projectId: string;
  /** 설정처럼 입력 위주인 화면은 폭을 좁힌다. */
  narrow?: boolean;
  /** 한눈에 보는 요약 화면은 아래쪽 여백을 줄인다. */
  tight?: boolean;
  editingDocument?: boolean;
  children(project: ProjectDetail, reload: () => Promise<void>): ReactNode;
}

export function ProjectScope(props: ScopeProps) {
  const { t } = useI18n();
  const missing = useMissingProject(props.projectId);
  if (missing && !props.editingDocument) {
    return <Page form><Note tone="stop">{t('app.loadFailed')}. {t('error.forbidden')}</Note></Page>;
  }
  return <ProjectContent key={props.projectId} {...props} missing={missing} />;
}

function ProjectContent({ projectId, narrow = false, tight = false, children, missing }: ScopeProps & { missing: boolean }) {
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
      {!missing && project.state === 'archived' ? <Note>{t('project.archived.note')}</Note> : null}
      {children(project, reload)}
    </Page>
  );
}
