import { LoadState, ToastProvider, useLoad } from './components.js';
import { api, ApiError } from './lib/api.js';
import { I18nProvider, useI18n } from './lib/i18n.js';
import { matchRoute, onLinkClick, usePath } from './lib/router.js';
import { Login } from './Login.js';
import { Members } from './projects/Project.js';
import { ProjectLayout } from './projects/ProjectLayout.js';
import { Projects } from './projects/Projects.js';
import { Settings } from './Settings.js';
import { Shell } from './Shell.js';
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
  return (
    <Shell me={me} wide={route.page === 'project' || route.page === 'task'}>
      {route.page === 'projects' ? (
        <Projects me={me} />
      ) : route.page === 'settings' ? (
        <Settings />
      ) : route.page === 'project' ? (
        <ProjectLayout projectId={route.id} tab={route.view === 'members' ? 'members' : 'tasks'}>
          {(project, reload) =>
            route.view === 'members' ? <Members me={me} project={project} onChanged={reload} /> : <Tasks project={project} view={route.view} />
          }
        </ProjectLayout>
      ) : route.page === 'task' ? (
        <ProjectLayout projectId={route.id} tab="tasks">
          {(project) => <Task project={project} taskId={route.taskId} />}
        </ProjectLayout>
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
