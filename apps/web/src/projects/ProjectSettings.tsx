import { useState } from 'react';
import { PageHead, Panel, useConfirm, useToast } from '../components.js';
import { api, type Me, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';
import { AccountSettings } from '../Settings.js';
import { Members } from './Project.js';

/** 프로젝트 설정. 탭 하나에 주제 하나만 둔다. */
export function ProjectSettings({ me, project, tab, onChanged }: { me: Me; project: ProjectDetail; tab: 'general' | 'members' | 'account'; onChanged(): Promise<void> }) {
  const { t } = useI18n();
  const base = `/projects/${project.id}/settings`;
  return (
    <>
      <PageHead title={t('nav.settings')} />
      <nav className="subnav" aria-label={t('psettings.tabs')}>
        <a href={base} onClick={onLinkClick} aria-current={tab === 'general' ? 'page' : undefined}>
          {t('psettings.general')}
        </a>
        <a href={`${base}/members`} onClick={onLinkClick} aria-current={tab === 'members' ? 'page' : undefined}>
          {t('project.tab.members')}
        </a>
        <a href={`${base}/account`} onClick={onLinkClick} aria-current={tab === 'account' ? 'page' : undefined}>
          {t('psettings.account')}
        </a>
      </nav>
      {tab === 'general' ? (
        <General project={project} onChanged={onChanged} />
      ) : tab === 'members' ? (
        <Members me={me} project={project} onChanged={onChanged} />
      ) : (
        <AccountSettings me={me} />
      )}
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
      <Panel id="psettings-project-title" title={t('psettings.project')} form>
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
        </div>
      </Panel>

      {project.role === 'owner' ? (
        <Panel id="archive-title" title={t('archive.title')} form next>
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
        </Panel>
      ) : null}
      {dialog}
    </>
  );
}
