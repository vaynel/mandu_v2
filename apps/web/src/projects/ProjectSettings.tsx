import { useState } from 'react';
import { useConfirm, useToast } from '../components.js';
import { api, type Me, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';
import { LanguageField } from '../Settings.js';
import { Members } from './Project.js';

/** 프로젝트 설정. 탭 하나에 주제 하나만 둔다. */
export function ProjectSettings({ me, project, tab, onChanged }: { me: Me; project: ProjectDetail; tab: 'general' | 'members'; onChanged(): Promise<void> }) {
  const { t } = useI18n();
  const base = `/projects/${project.id}/settings`;
  return (
    <>
      <div className="pagehead">
        <h1>{t('nav.settings')}</h1>
      </div>
      <nav className="subnav" aria-label={t('psettings.tabs')}>
        <a href={base} onClick={onLinkClick} aria-current={tab === 'general' ? 'page' : undefined}>
          {t('psettings.general')}
        </a>
        <a href={`${base}/members`} onClick={onLinkClick} aria-current={tab === 'members' ? 'page' : undefined}>
          {t('project.tab.members')}
        </a>
      </nav>
      {tab === 'general' ? <General project={project} onChanged={onChanged} /> : <Members me={me} project={project} onChanged={onChanged} />}
    </>
  );
}

function General({ project, onChanged }: { project: ProjectDetail; onChanged(): Promise<void> }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const editable = project.state === 'active';

  async function change(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await run();
      toast(done);
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
    await onChanged();
  }

  async function archive() {
    const ok = await ask({ title: t('archive.confirm.title'), body: t('archive.confirm.body'), action: t('archive.button') });
    if (ok) await change(() => api.archive(project.id, project.version), t('archive.done'));
  }

  return (
    <>
      <section className="panel formpanel" aria-labelledby="psettings-project-title">
        <header className="panel__head">
          <h2 id="psettings-project-title">{t('psettings.project')}</h2>
        </header>
        <div className="panel__body form">
          <div className="frow">
            <span className="frow__label">{t('create.name')}</span>
            <div className="frow__ctl">
              <span className="frow__value">{project.name}</span>
            </div>
          </div>
          <div className="frow">
            <span className="frow__label">{t('create.timeZone')}</span>
            <div className="frow__ctl">
              <span className="frow__value">{project.timeZone}</span>
              <small>{t('create.timeZone.hint')}</small>
            </div>
          </div>
          <div className="frow">
            <span className="frow__label">{t('psettings.myRole')}</span>
            <div className="frow__ctl">
              <span className="tag">{t(`role.${project.role}` as MessageKey)}</span>
            </div>
          </div>
          <LanguageField />
        </div>
      </section>

      {project.role === 'owner' ? (
        <section className="panel formpanel panel--next" aria-labelledby="archive-title">
          <header className="panel__head">
            <h2 id="archive-title">{t('archive.title')}</h2>
          </header>
          <div className="panel__body form">
            <div className="frow">
              <span className="frow__label">{t(editable ? 'archive.row' : 'restore.row')}</span>
              <div className="frow__ctl">
                {editable ? (
                  <button className="btn" type="button" disabled={busy} onClick={() => void archive()}>
                    {t('archive.button')}
                  </button>
                ) : (
                  <button className="btn btn--primary" type="button" disabled={busy} onClick={() => void change(() => api.restore(project.id, project.version), t('restore.done'))}>
                    {t('restore.button')}
                  </button>
                )}
                <small>{t(editable ? 'archive.hint' : 'restore.hint')}</small>
              </div>
            </div>
          </div>
        </section>
      ) : null}
      {dialog}
    </>
  );
}
