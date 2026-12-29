import { MockSettings } from '../MockRuns.js';
import { useState } from 'react';
import { useConfirm, useToast } from '../feedback.js';
import { api, type Me, type ProjectDetail } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';
import { useLoad } from '../lib/load.js';
import { useRevisit } from '../lib/revisit.js';
import { AccountSettings } from '../Settings.js';
import { Checkbox } from '../ui/Checkbox.js';
import { Button } from '../ui/Button.js';
import { Field } from '../ui/Field.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Segmented } from '../ui/Segmented.js';
import { Tag } from '../ui/Tag.js';
import { Members } from './Project.js';

/** 프로젝트 설정. 탭 하나에 주제 하나만 둔다. */
export function ProjectSettings({ me, project, tab, onChanged }: { me: Me; project: ProjectDetail; tab: 'general' | 'members' | 'account'; onChanged(): Promise<void> }) {
  const { t } = useI18n();
  const base = `/projects/${project.id}/settings`;
  return (
    <>
      <PageHead title={t('nav.settings')} />
      <div>
        <Segmented
          label={t('psettings.tabs')}
          onNavigate={onLinkClick}
          items={[
            { href: base, label: t('psettings.general'), current: tab === 'general' },
            { href: `${base}/members`, label: t('project.tab.members'), current: tab === 'members' },
            { href: `${base}/account`, label: t('psettings.account'), current: tab === 'account' },
          ]}
        />
      </div>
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
    // 보관하면 이 프로젝트의 것이 내 결정함에서 빠지고 복구하면 돌아온다. 위쪽 줄의 개수를 다시 읽는다.
    decisionsChanged();
    await onChanged();
  }

  async function archive() {
    const ok = await ask({ title: t('archive.confirm.title'), body: t('archive.confirm.body'), action: t('archive.button') });
    if (ok) await change(() => api.archive(project.id, project.version), t('archive.done'));
  }

  return (
    <>
      <Panel id="psettings-project-title" title={t('psettings.project')}>
        <div className="flex flex-col gap-5">
          <Field label={t('create.name')}>
            <span>{project.name}</span>
          </Field>
          <Field label={t('create.timeZone')} hint={t('create.timeZone.hint')}>
            <span>{project.timeZone}</span>
          </Field>
          <Field label={t('psettings.myRole')}>
            <Tag>{t(`role.${project.role}` as MessageKey)}</Tag>
          </Field>
        </div>
      </Panel>

      {project.mockRuns && project.role === 'owner' && editable ? <MockSettings key={project.id} project={project.id} onChanged={onChanged} /> : null}
      {project.role === 'owner' && editable ? <Repository key={project.id} project={project} onChanged={onChanged} /> : null}
      {project.role === 'owner' ? (
        <Panel id="archive-title" title={t('archive.title')}>
          <Field label={t(editable ? 'archive.row' : 'restore.row')} hint={t(editable ? 'archive.hint' : 'restore.hint')}>
            {editable ? (
              <Button disabled={busy} onClick={() => void archive()}>
                {t('archive.button')}
              </Button>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void change(() => api.restore(project.id, project.version), t('restore.done'))}>
                {t('restore.button')}
              </Button>
            )}
          </Field>
        </Panel>
      ) : null}
      {dialog}
    </>
  );
}

function Repository({ project, onChanged }: { project: ProjectDetail; onChanged(): Promise<void> }) {
  const { t, errorText } = useI18n();
  const { result, reload } = useLoad(() => api.github(project.id), project.id);
  useRevisit(() => void reload(), result.state === 'ready' && result.data.connected ? 30_000 : undefined);
  const { ask, dialog } = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (result.state !== 'ready' || (!result.data.available && !result.data.connected)) return null;
  const { connected, name } = result.data;

  async function change(enabled?: boolean) {
    if (enabled === undefined && connected && !(await ask({ title: t('github.disconnect'), body: t('github.confirm'), action: t('github.disconnect'), danger: true }))) return;
    setBusy(true);
    try {
      if (enabled === undefined) await api.setGithub(project, !connected);
      else await api.allowPulls(project, enabled);
    } catch (error) {
      toast(errorText(error));
    } finally {
      await Promise.all([onChanged(), reload()]);
      setBusy(false);
    }
  }

  return (
    <Panel id="github-title" title={t('github.repository')}>
      <Field label={t(connected ? 'github.connected' : 'github.approved')} hint={t('github.sharing')}>
        {name && <bdi className="max-w-full wrap-anywhere">{name}</bdi>}
        <Button disabled={busy} onClick={() => void change()}>{t(connected ? 'github.disconnect' : 'github.connect')}</Button>
      </Field>
      {result.data.createPulls !== undefined && (
        <Checkbox checked={result.data.createPulls} disabled={busy} hint={t('github.allowHint')}
          onChange={(event) => void change(event.target.checked)}>{t('github.allow')}</Checkbox>
      )}
      {dialog}
    </Panel>
  );
}
