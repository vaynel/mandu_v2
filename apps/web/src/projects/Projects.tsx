import { Plus } from 'lucide-react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { initial, LoadState, PageHead, useLoad, useToast } from '../components.js';
import { api, ApiError, type Me, type ProjectSummary, type ReceivedInvitation } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick } from '../lib/router.js';

/** 로그인한 뒤 첫 화면: 참여 중인 프로젝트, 받은 초대, 새 프로젝트 만들기. */
export function Projects({ me }: { me: Me }) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  // 두 목록은 서로 기다리지 않게 함께 불러온다.
  const { result, reload } = useLoad(() => Promise.all([api.projects(), api.receivedInvitations()]), 'projects');

  if (result.state !== 'ready') {
    return (
      <div className="page page--form">
        <LoadState result={result} retry={() => void reload()} />
      </div>
    );
  }
  const [projects, invitations] = result.data;

  return (
    <div className="page page--form">
      <PageHead
        title={t('projects.title')}
        actions={
          me.canCreateProjects && !creating ? (
            <button className="btn btn--primary" type="button" onClick={() => setCreating(true)}>
              <Plus className="ic" aria-hidden="true" />
              {t('projects.new')}
            </button>
          ) : null
        }
      />

      {creating ? <CreateProject onDone={(project) => navigate(`/projects/${project.id}`)} onCancel={() => setCreating(false)} /> : null}

      <section className="panel" aria-labelledby="joined-title">
        <header className="panel__head">
          <h2 id="joined-title">{t('projects.joined')}</h2>
          <span className="panel__note">{t('projects.count', { count: projects.length })}</span>
        </header>
        {projects.length === 0 ? (
          <div className="panel__body emptynote">
            <p>{t(me.canCreateProjects ? 'projects.empty.canCreate' : 'projects.empty.noCreate')}</p>
            {me.canCreateProjects ? null : <p>{t('projects.empty.askOperator')}</p>}
          </div>
        ) : (
          <ul className="rows rows--lg">
            {projects.map((project) => (
              <li key={project.id}>
                <a href={`/projects/${project.id}`} onClick={onLinkClick}>
                  <span className="switcher__glyph" aria-hidden="true">
                    {initial(project.name)}
                  </span>
                  <span className="rows__main">
                    <strong>{project.name}</strong>
                    <small>{t(`role.${project.role}` as MessageKey)}</small>
                  </span>
                  {project.state === 'archived' ? <span className="tag tag--line">{t('projects.archived')}</span> : null}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {invitations.length > 0 ? <Invitations invitations={invitations} onChanged={() => void reload()} /> : null}

      <AccountCode me={me} />
    </div>
  );
}

function Invitations({ invitations, onChanged }: { invitations: ReceivedInvitation[]; onChanged(): void }) {
  const { t, date, errorText } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function answer(invitation: ReceivedInvitation, accept: boolean) {
    setBusy(invitation.id);
    try {
      if (accept) {
        const projectId = await api.acceptInvitation(invitation.id);
        toast(t(invitation.role === 'owner' ? 'projects.transfer.accepted' : 'projects.invitation.accepted', { project: invitation.projectName }));
        navigate(`/projects/${projectId}`);
        return;
      }
      await api.declineInvitation(invitation.id);
      toast(t('projects.invitation.declined'));
    } catch (error) {
      // 그사이 취소됐거나 만료된 초대는 권한 없음으로 돌아온다.
      toast(error instanceof ApiError && error.code === 'forbidden' ? t('projects.invitation.gone') : errorText(error));
    } finally {
      setBusy(null);
    }
    onChanged();
  }

  return (
    <section className="panel panel--next" aria-labelledby="invited-title">
      <header className="panel__head">
        <h2 id="invited-title">{t('projects.invitations')}</h2>
        <span className="panel__note">{t('projects.count', { count: invitations.length })}</span>
      </header>
      <ul className="rows rows--lg">
        {invitations.map((invitation) => (
          <li key={invitation.id}>
            <div className="rows__static">
              <span className="switcher__glyph switcher__glyph--ghost" aria-hidden="true">
                {initial(invitation.projectName)}
              </span>
              <span className="rows__main">
                <strong>{invitation.projectName}</strong>
                <small>
                  {t(invitation.role === 'owner' ? 'projects.transfer.detail' : 'projects.invitation.detail', {
                    inviter: invitation.invitedBy,
                    role: t(`role.${invitation.role}` as MessageKey),
                    date: date(invitation.expiresAt),
                  })}
                </small>
              </span>
              <button className="btn" type="button" disabled={busy !== null} onClick={() => void answer(invitation, false)}>
                {t('projects.invitation.decline')}
              </button>
              <button className="btn btn--primary" type="button" disabled={busy !== null} onClick={() => void answer(invitation, true)}>
                {t('projects.invitation.accept')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['Asia/Seoul', 'UTC'];
  }
}

function CreateProject({ onDone, onCancel }: { onDone(project: ProjectSummary): void; onCancel(): void }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const nameId = useId();
  const zoneId = useId();
  const errorId = useId();
  const zones = useMemo(timeZones, []);
  const [name, setName] = useState('');
  const [timeZone, setTimeZone] = useState(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zones.includes(local) ? local : 'Asia/Seoul';
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 120) {
      setError(t('create.invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const project = await api.createProject({ name: trimmed, timeZone });
      toast(t('create.done', { project: project.name }));
      onDone(project);
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : '';
      setError(code === 'invalid_request' ? t('create.invalid') : code === 'forbidden' ? t('create.forbidden') : errorText(failure));
      setBusy(false);
    }
  }

  return (
    <section className="panel formpanel panel--before" aria-labelledby="create-title">
      <header className="panel__head">
        <h2 id="create-title">{t('create.title')}</h2>
        <span className="panel__note">{t('create.hint')}</span>
      </header>
      <form className="panel__body form" onSubmit={(event) => void submit(event)} noValidate>
        <div className="frow">
          <label className="frow__label" htmlFor={nameId}>
            {t('create.name')}
          </label>
          <div className="frow__ctl">
            <input
              id={nameId}
              className="inp"
              name="name"
              value={name}
              maxLength={120}
              autoComplete="off"
              autoFocus
              placeholder={t('create.name.placeholder')}
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : errorId}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        <div className="frow">
          <label className="frow__label" htmlFor={zoneId}>
            {t('create.timeZone')}
          </label>
          <div className="frow__ctl">
            <select id={zoneId} className="inp" name="timeZone" value={timeZone} onChange={(event) => setTimeZone(event.target.value)}>
              {zones.map((zone) => (
                <option key={zone}>{zone}</option>
              ))}
            </select>
            <small>{t('create.timeZone.hint')}</small>
          </div>
        </div>
        {error === null ? null : (
          <p className="formerror" id={errorId} role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button className="btn btn--primary" type="submit" disabled={busy}>
            {t('create.submit')}
          </button>
          <button className="btn" type="button" onClick={onCancel} disabled={busy}>
            {t('create.cancel')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** 초대받을 때 알려 줄 내 계정 코드. 초대는 이메일이 아니라 이 코드로 대상을 정한다. */
function AccountCode({ me }: { me: Me }) {
  const { t } = useI18n();
  const toast = useToast();

  async function copy() {
    try {
      await navigator.clipboard.writeText(me.id);
      toast(t('account.code.copied'));
    } catch {
      toast(t('account.code.copyFailed'));
    }
  }

  return (
    <section className="panel panel--next" aria-labelledby="code-title">
      <header className="panel__head">
        <h2 id="code-title">{t('account.code')}</h2>
      </header>
      <div className="panel__body codebox">
        <code translate="no">{me.id}</code>
        <button className="btn" type="button" onClick={() => void copy()}>
          {t('account.code.copy')}
        </button>
        <p>{t('account.code.hint')}</p>
      </div>
    </section>
  );
}
