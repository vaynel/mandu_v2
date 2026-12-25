import { AppShell } from './AppShell.js';
import { LoadState, ToastProvider } from './feedback.js';
import { api, ApiError } from './lib/api.js';
import { I18nProvider, useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import type { MessageKey } from './lib/messages.js';
import { matchRoute, navItemOf, onLinkClick, usePath } from './lib/router.js';
import { Decision } from './Decision.js';
import { Decisions } from './Decisions.js';
import { Guide } from './guide/Guide.js';
import { Login } from './Login.js';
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

function Screens() {
  const { t } = useI18n();
  const path = usePath();
  const { result, reload } = useLoad(() => api.me(), 'me');

  if (result.state === 'error' && result.error instanceof ApiError && result.error.status === 401) {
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

  const projectId = route.page === 'project' || route.page === 'task' ? route.id : null;
  const top = route.page === 'decision' ? 'decisions' : route.page === 'decisions' || route.page === 'search' || route.page === 'settings' ? route.page : null;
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
      ) : (
        <Soon title={`nav.${route.view}` as MessageKey} body={`soon.${route.view}` as MessageKey} />
      )}
    </AppShell>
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
