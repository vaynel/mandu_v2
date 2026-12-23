import { AppShell } from './AppShell.js';
import { LoadState, ToastProvider, useLoad } from './components.js';
import { api, ApiError } from './lib/api.js';
import { I18nProvider, useI18n } from './lib/i18n.js';
import type { MessageKey } from './lib/messages.js';
import { matchRoute, navItemOf, onLinkClick, usePath } from './lib/router.js';
import { Login } from './Login.js';
import { ProjectScope } from './projects/ProjectLayout.js';
import { ProjectSettings } from './projects/ProjectSettings.js';
import { Projects } from './projects/Projects.js';
import { Settings } from './Settings.js';
import { Shell } from './Shell.js';
import { Soon } from './Soon.js';
import { Task } from './tasks/Task.js';
import { Tasks } from './tasks/Tasks.js';

function Screens() {
  const { t } = useI18n();
  const path = usePath();
  const { result, reload } = useLoad(() => api.me(), 'me');

  if (result.state === 'error' && result.error instanceof ApiError && result.error.status === 401) {
    return <Login returnTo={`${path}${window.location.search}`} />;
  }
  if (result.state !== 'ready') {
    return (
      <main className="main">
        <LoadState result={result} retry={() => void reload()} />
      </main>
    );
  }

  const me = result.data;
  const route = matchRoute(path);

  // 프로젝트 안의 화면과 내 결정함, 검색은 왼쪽 메뉴가 있는 틀에서 연다.
  if (route.page === 'project' || route.page === 'task' || route.page === 'decisions' || route.page === 'search') {
    const projectId = route.page === 'project' || route.page === 'task' ? route.id : null;
    return (
      <AppShell me={me} projectId={projectId} active={navItemOf(route)} top={route.page === 'decisions' || route.page === 'search' ? route.page : null}>
        {route.page === 'decisions' ? (
          <Soon title="nav.decisions" body="soon.decisions" />
        ) : route.page === 'search' ? (
          <Soon title="soon.search.title" body="soon.search" />
        ) : route.page === 'task' ? (
          <ProjectScope projectId={route.id}>{(project) => <Task project={project} taskId={route.taskId} />}</ProjectScope>
        ) : route.view === 'board' || route.view === 'list' ? (
          <ProjectScope projectId={route.id}>{(project) => <Tasks project={project} view={route.view === 'list' ? 'list' : 'board'} />}</ProjectScope>
        ) : route.view === 'settings' || route.view === 'members' ? (
          <ProjectScope projectId={route.id} narrow>
            {(project, reload) => <ProjectSettings me={me} project={project} tab={route.view === 'members' ? 'members' : 'general'} onChanged={reload} />}
          </ProjectScope>
        ) : (
          <Soon title={`nav.${route.view}` as MessageKey} body={`soon.${route.view}` as MessageKey} />
        )}
      </AppShell>
    );
  }

  return (
    <Shell me={me}>
      {route.page === 'projects' ? (
        <Projects me={me} />
      ) : route.page === 'settings' ? (
        <Settings />
      ) : (
        <div className="loadnote">
          <p>{t('app.notFound.title')}</p>
          <a className="btn" href="/" onClick={onLinkClick}>
            {t('app.notFound.back')}
          </a>
        </div>
      )}
    </Shell>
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
