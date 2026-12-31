import { Personas } from './projects/Personas.js';
import { useEffect, useState } from 'react';
import { AppShell } from './AppShell.js';
import { LoadState, ToastProvider } from './feedback.js';
import { api, ApiError, SESSION_ENDED } from './lib/api.js';
import { I18nProvider, useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import type { MessageKey } from './lib/messages.js';
import { useRevisit } from './lib/revisit.js';
import { matchRoute, navItemOf, onLinkClick, type Route, usePath } from './lib/router.js';
import { Decision } from './Decision.js';
import { Decisions } from './Decisions.js';
import { Document } from './documents/Document.js';
import { EditDocument, NewDocument } from './documents/DocumentForm.js';
import { DocumentRequest } from './documents/Request.js';
import { Wiki } from './documents/Wiki.js';
import { Guide } from './guide/Guide.js';
import { Login } from './Login.js';
import { Dashboard } from './projects/Dashboard.js';
import { ProjectScope } from './projects/ProjectLayout.js';
import { ProjectSettings } from './projects/ProjectSettings.js';
import { Projects } from './projects/Projects.js';
import { Settings } from './Settings.js';
import { Soon } from './Soon.js';
import { Task } from './tasks/Task.js';
import { Tasks } from './tasks/Tasks.js';
import { Button } from './ui/Button.js';
import { Page } from './ui/Page.js';
import { PageHead } from './ui/PageHead.js';

// 화면을 열어 둔 동안과 브라우저가 멈췄다 돌아왔을 때도 확인한다.
// 다른 요청의 401도 바로 반영한다. 일시 장애에는 작성 중인 내용을 유지하고 다음 차례에 다시 확인한다.
function useSessionEnded(userId: string | null) {
  const [ended, setEnded] = useState(false);
  const check = () => {
    if (userId === null || ended) return;
    void api.me().then((user) => {
      if (user.id !== userId) window.location.reload();
    }, () => {
      // 401은 공통 처리에서 알린다. 연결 오류는 로그인 종료가 아니다.
    });
  };
  useRevisit(check, 30_000);
  useEffect(() => {
    const end = () => setEnded(true);
    window.addEventListener(SESSION_ENDED, end);
    return () => window.removeEventListener(SESSION_ENDED, end);
  }, []);
  return ended;
}

function Screens() {
  const { t } = useI18n();
  const path = usePath();
  const { result, reload } = useLoad(() => api.me(), 'me');

  const ended = useSessionEnded(result.state === 'ready' ? result.data.id : null);
  if (ended || (result.state === 'error' && result.error instanceof ApiError && result.error.status === 401)) {
    return <Login returnTo={`${path}${window.location.search}`} />;
  }
  if (result.state !== 'ready') {
    return (
      <main>
        <Page form>
          <LoadState result={result} retry={() => void reload()} />
        </Page>
      </main>
    );
  }

  const me = result.data;
  const route = matchRoute(path);
  // 견본 화면은 옛 스타일의 앱 틀 없이 새 값만으로 그린다.
  if (route.page === 'guide') return <Guide />;

  const isDocument = route.page === 'document' || route.page === 'document-new';
  const projectId = route.page === 'project' || route.page === 'task' ? route.id : isDocument ? route.project : null;
  const top = route.page === 'decision' || route.page === 'document-request' ? 'decisions' : isDocument && route.project === null ? 'settings' : route.page === 'decisions' || route.page === 'search' || route.page === 'settings' ? route.page : null;
  return (
    // 프로젝트 목록 화면에서 프로젝트를 만들거나 초대를 수락하면 주소가 바뀌므로, 그때 왼쪽 목록도 다시 읽는다.
    <AppShell me={me} projectId={projectId} active={navItemOf(route)} top={top} reloadKey={route.page}>
      {route.page === 'projects' ? (
        <Projects me={me} />
      ) : route.page === 'settings' ? (
        <Settings me={me} />
      ) : route.page === 'decisions' ? (
        <Decisions />
      ) : route.page === 'decision' ? (
        <Decision id={route.id} />
      ) : route.page === 'document-request' ? (
        <DocumentRequest id={route.id} />
      ) : route.page === 'document' || route.page === 'document-new' ? (
        <DocumentScope route={route} />
      ) : route.page === 'search' ? (
        <Soon title="soon.search.title" body="soon.search" />
      ) : route.page === 'task' ? (
        <ProjectScope projectId={route.id}>{(project) => <Task project={project} taskId={route.taskId} />}</ProjectScope>
      ) : route.page === 'not-found' ? (
        <Page form>
          <PageHead title={t('app.notFound.title')} />
          <div>
            <Button href="/" onClick={onLinkClick}>
              {t('app.notFound.back')}
            </Button>
          </div>
        </Page>
      ) : route.view === 'board' || route.view === 'list' || route.view === 'calendar' ? (
        <ProjectScope projectId={route.id}>{(project) => <Tasks me={me} project={project} view={route.view as 'board' | 'list' | 'calendar'} />}</ProjectScope>
      ) : route.view === 'settings' || route.view === 'members' || route.view === 'account' ? (
        <ProjectScope projectId={route.id} narrow>
          {(project, reload) => (
            <ProjectSettings me={me} project={project} tab={route.view === 'settings' ? 'general' : (route.view as 'members' | 'account')} onChanged={reload} />
          )}
        </ProjectScope>
      ) : route.view === 'team' ? (
        <ProjectScope projectId={route.id} key={route.id}>
          {(project, reload) => <Personas me={me} project={project} reload={reload} />}
        </ProjectScope>
      ) : route.view === 'wiki' ? (
        <ProjectScope projectId={route.id} narrow>
          {(project) => <Wiki project={project} />}
        </ProjectScope>
      ) : route.view === 'dashboard' ? (
        <ProjectScope projectId={route.id} narrow tight>
          {(project) => <Dashboard project={project} />}
        </ProjectScope>
      ) : (
        <Soon title={`nav.${route.view}` as MessageKey} body={`soon.${route.view}` as MessageKey} />
      )}
    </AppShell>
  );
}

/** 문서와 그 입력 화면. 프로젝트 문서는 프로젝트의 정보를 읽은 뒤에, 공통 규칙은 바로 그린다. */
function DocumentScope({ route }: { route: Extract<Route, { page: 'document' | 'document-new' }> }) {
  const screen =
    route.page === 'document-new' ? (
      <NewDocument projectId={route.project} />
    ) : route.edit ? (
      <EditDocument projectId={route.project} id={route.id} />
    ) : (
      <Document projectId={route.project} id={route.id} />
    );
  if (route.project === null) return <Page form>{screen}</Page>;
  return (
    <ProjectScope projectId={route.project} narrow editingDocument={route.page === 'document' && route.edit}>
      {() => screen}
    </ProjectScope>
  );
}

export function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <Screens />
      </ToastProvider>
    </I18nProvider>
  );
}
