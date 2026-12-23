import { ChevronLeft, Clock } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { initial, LoadState, useConfirm, useLoad, useToast } from '../components.js';
import { api, ApiError, type GrantableRole, type Me, type Member, type ProjectDetail, type Role, type SentInvitation } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick } from '../lib/router.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** 그 역할이 줄 수 있는 역할. 소유자는 관리자까지, 관리자는 구성원과 열람자만. */
function grantable(role: Role): GrantableRole[] {
  if (role === 'owner') return ['admin', 'member', 'viewer'];
  if (role === 'admin') return ['member', 'viewer'];
  return [];
}

/** 프로젝트 화면. 업무와 Wiki가 생기기 전까지는 구성원과 초대를 다룬다. */
export function Project({ me, projectId }: { me: Me; projectId: string }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const { result, reload } = useLoad(async () => {
    const project = await api.project(projectId);
    // 보낸 초대는 소유자와 관리자만 볼 수 있다.
    const sent = grantable(project.role).length > 0 ? await api.sentInvitations(projectId) : [];
    return { project, sent };
  }, projectId);
  const [busy, setBusy] = useState(false);

  if (result.state !== 'ready') {
    return (
      <>
        <BackLink />
        <LoadState result={result} retry={() => void reload()} />
      </>
    );
  }
  const { project, sent } = result.data;
  const roles = grantable(project.role);
  const editable = project.state === 'active';

  /** 변경 한 건을 보내고 화면을 새로 읽는다. 그사이 바뀌었으면 알리고 최신 내용을 보여 준다. */
  async function change(run: () => Promise<unknown>, done: string, after?: () => void) {
    setBusy(true);
    try {
      await run();
      toast(done);
      if (after !== undefined) {
        after();
        return;
      }
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
    await reload();
  }

  const canManage = (member: Member) => editable && member.id !== me.id && member.role !== 'owner' && roles.includes(member.role as GrantableRole);

  async function remove(member: Member) {
    const ok = await ask({
      title: t('members.remove.title', { name: member.displayName }),
      body: t('members.remove.body'),
      action: t('members.remove'),
      danger: true,
    });
    if (ok) await change(() => api.removeMember(project.id, member.id, project.version), t('members.removed', { name: member.displayName }));
  }

  async function leave() {
    const ok = await ask({ title: t('members.leave.title'), body: t('members.leave.body'), action: t('members.leave'), danger: true });
    if (ok) await change(() => api.leave(project.id, project.version), t('members.left'), () => navigate('/'));
  }

  async function archive() {
    const ok = await ask({ title: t('archive.confirm.title'), body: t('archive.confirm.body'), action: t('archive.button') });
    if (ok) await change(() => api.archive(project.id, project.version), t('archive.done'));
  }

  return (
    <>
      <BackLink />
      <div className="pagehead">
        <span className="switcher__glyph switcher__glyph--lg" aria-hidden="true">
          {initial(project.name)}
        </span>
        <h1>{project.name}</h1>
        <span className="tag">{t(`role.${project.role}` as MessageKey)}</span>
        {project.state === 'archived' ? <span className="tag tag--line">{t('projects.archived')}</span> : null}
      </div>
      {project.state === 'archived' ? (
        <p className="notice" role="note">
          {t('project.archived.note')}
        </p>
      ) : null}

      <section className="panel" aria-labelledby="members-title">
        <header className="panel__head">
          <h2 id="members-title">{t('members.title')}</h2>
          <span className="panel__note">{t('members.count', { count: project.members.length })}</span>
        </header>
        <div className="tablewrap">
          <table className="table roster roster--members">
            <thead>
              <tr>
                <th scope="col">{t('members.name')}</th>
                <th scope="col">{t('members.role')}</th>
                <th scope="col">
                  <span className="sr">{t('members.manage')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {project.members.map((member) => (
                <tr key={member.id}>
                  <td>
                    <span className="who">
                      <span className="av" aria-hidden="true">
                        {initial(member.displayName)}
                      </span>
                      <span>{member.displayName}</span>
                    </span>
                    {member.id === me.id ? <span className="count roster__me">{t('members.me')}</span> : null}
                  </td>
                  <td>
                    {canManage(member) ? (
                      <select
                        className="inp"
                        value={member.role}
                        disabled={busy}
                        aria-label={t('members.roleOf', { name: member.displayName })}
                        onChange={(event) => {
                          const role = event.target.value as GrantableRole;
                          void change(
                            () => api.changeRole(project.id, member.id, role, project.version),
                            t('members.roleChanged', { name: member.displayName, role: t(`role.${role}` as MessageKey) }),
                          );
                        }}
                      >
                        {roles.map((role) => (
                          <option key={role} value={role}>
                            {t(`role.${role}` as MessageKey)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="tag">{t(`role.${member.role}` as MessageKey)}</span>
                    )}
                  </td>
                  <td className="roster__actions">
                    {canManage(member) ? (
                      <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => void remove(member)}>
                        {t('members.remove')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {roles.length > 0 && editable ? (
        <InviteForm projectId={project.id} roles={roles} onSent={() => void reload()} />
      ) : null}

      {roles.length > 0 ? (
        <SentInvitations
          invitations={sent}
          // 관리자는 자기가 줄 수 있는 역할의 초대만 취소할 수 있다.
          canCancel={(invitation) => editable && roles.includes(invitation.role)}
          busy={busy}
          onCancel={(invitation) => void change(() => api.cancelInvitation(invitation.id), t('sent.canceled'))}
        />
      ) : null}

      <section className="panel panel--next" aria-labelledby="pending-title">
        <header className="panel__head">
          <h2 id="pending-title">{t('project.pending.title')}</h2>
        </header>
        <div className="panel__body emptynote">
          <p>{t('project.pending.body')}</p>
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
                  <button
                    className="btn btn--primary"
                    type="button"
                    disabled={busy}
                    onClick={() => void change(() => api.restore(project.id, project.version), t('restore.done'))}
                  >
                    {t('restore.button')}
                  </button>
                )}
                <small>{t(editable ? 'archive.hint' : 'restore.hint')}</small>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <p className="leave">
          <button className="btn btn--quiet btn--stop" type="button" disabled={busy} onClick={() => void leave()}>
            {t('members.leave')}
          </button>
        </p>
      )}
      {dialog}
    </>
  );
}

function BackLink() {
  const { t } = useI18n();
  return (
    <p className="backlink">
      <a href="/" onClick={onLinkClick}>
        <ChevronLeft className="ic" aria-hidden="true" />
        {t('project.back')}
      </a>
    </p>
  );
}

function InviteForm({ projectId, roles, onSent }: { projectId: string; roles: GrantableRole[]; onSent(): void }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const accountId = useId();
  const roleId = useId();
  const errorId = useId();
  const [account, setAccount] = useState('');
  const [role, setRole] = useState<GrantableRole>(roles.includes('member') ? 'member' : roles[0]!);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const code = account.trim().toLowerCase();
    if (!UUID.test(code)) {
      setError(t('invite.format'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.invite(projectId, { accountId: code, role });
      setAccount('');
      toast(t('invite.sent'));
      onSent();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.code === 'invalid_request' ? t('invite.invalid') : errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel formpanel panel--next" aria-labelledby="invite-title">
      <header className="panel__head">
        <h2 id="invite-title">{t('invite.title')}</h2>
      </header>
      <form className="panel__body form" onSubmit={(event) => void submit(event)} noValidate>
        <div className="frow">
          <label className="frow__label" htmlFor={accountId}>
            {t('invite.account')}
          </label>
          <div className="frow__ctl">
            <input
              id={accountId}
              className="inp inp--code"
              name="accountId"
              value={account}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('invite.account.placeholder')}
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : errorId}
              onChange={(event) => setAccount(event.target.value)}
            />
            <small>{t('invite.account.hint')}</small>
          </div>
        </div>
        <div className="frow">
          <label className="frow__label" htmlFor={roleId}>
            {t('invite.role')}
          </label>
          <div className="frow__ctl">
            <select id={roleId} className="inp" name="role" value={role} onChange={(event) => setRole(event.target.value as GrantableRole)}>
              {roles.map((item) => (
                <option key={item} value={item}>
                  {t(`role.${item}` as MessageKey)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {error === null ? null : (
          <p className="formerror" id={errorId} role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button className="btn btn--primary" type="submit" disabled={busy}>
            {t('invite.submit')}
          </button>
        </div>
      </form>
    </section>
  );
}

function SentInvitations({
  invitations,
  canCancel,
  busy,
  onCancel,
}: {
  invitations: SentInvitation[];
  canCancel(invitation: SentInvitation): boolean;
  busy: boolean;
  onCancel(invitation: SentInvitation): void;
}) {
  const { t, date } = useI18n();
  return (
    <section className="panel panel--next" aria-labelledby="sent-title">
      <header className="panel__head">
        <h2 id="sent-title">{t('sent.title')}</h2>
        <span className="panel__note">{t('sent.note')}</span>
      </header>
      {invitations.length === 0 ? (
        <div className="panel__body emptynote">
          <p>{t('sent.empty')}</p>
        </div>
      ) : (
        <ul className="rows">
          {invitations.map((invitation) => (
            <li key={invitation.id}>
              <div className="rows__static">
                <span className="rows__mark">
                  <Clock className="ic" aria-hidden="true" />
                </span>
                <span className="rows__main">
                  <strong>{invitation.account.displayName}</strong>
                  <small>
                    {t('sent.detail', {
                      role: t(`role.${invitation.role}` as MessageKey),
                      inviter: invitation.invitedBy,
                      date: date(invitation.expiresAt),
                    })}
                  </small>
                </span>
                {canCancel(invitation) ? (
                  <button className="btn btn--quiet" type="button" disabled={busy} onClick={() => onCancel(invitation)}>
                    {t('sent.cancel')}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
