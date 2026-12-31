import { Plus } from 'lucide-react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, ApiError, type Me, type ProjectSummary, type ReceivedInvitation } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { usePersonName } from '../lib/people.js';
import type { MessageKey } from '../lib/messages.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { Who } from '../ui/Avatar.js';
import { Button } from '../ui/Button.js';
import { Code } from '../ui/Code.js';
import { Field } from '../ui/Field.js';
import { Input, Select } from '../ui/Input.js';
import { EmptyNote } from '../ui/Note.js';
import { Page } from '../ui/Page.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Glyph, Row, Rows } from '../ui/Rows.js';
import { Tag } from '../ui/Tag.js';
import { useRevisit } from '../lib/revisit.js';
import { PendingDeletions } from './PendingDeletions.js';

/** 로그인한 뒤 첫 화면: 참여 중인 프로젝트, 받은 초대, 새 프로젝트 만들기. */
export function Projects({ me }: { me: Me }) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  return (
    <Page form>
      <PageHead
        title={t('projects.title')}
        actions={
          me.canCreateProjects && !creating ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              {t('projects.new')}
            </Button>
          ) : null
        }
      />

      {creating ? <CreateProject onDone={(project) => navigate(`/projects/${project.id}`)} onCancel={() => setCreating(false)} /> : null}

      <ProjectLists me={me} />
      <AccountCode me={me} />
    </Page>
  );
}

function ProjectLists({ me }: { me: Me }) {
  const { t } = useI18n();
  // 두 목록은 서로 기다리지 않게 함께 불러온다.
  const { result, reload } = useLoad(() => Promise.all([api.projects(), api.receivedInvitations()]), 'projects');

  useRevisit(() => void reload(), 30_000);
  if (result.state !== 'ready') {
    return (
      <LoadState result={result} retry={() => void reload()} />
    );
  }
  const [projects, invitations] = result.data;

  return (
    <>
      <Panel id="joined-title" title={t('projects.joined')} note={t('projects.count', { count: projects.length })} flush>
        {projects.length === 0 ? (
          <EmptyNote>
            {t(me.canCreateProjects ? 'projects.empty.canCreate' : 'projects.empty.noCreate')}
            {me.canCreateProjects ? null : ` ${t('projects.empty.askOperator')}`}
          </EmptyNote>
        ) : (
          <Rows>
            {projects.map((project) => (
              <Row key={project.id} href={`/projects/${project.id}`} onNavigate={onLinkClick} lead={<Glyph name={project.name} />} title={project.name} sub={t(`role.${project.role}` as MessageKey)}>
                {project.state === 'archived' ? <Tag tone="line">{t('projects.archived')}</Tag> : null}
              </Row>
            ))}
          </Rows>
        )}
      </Panel>

      {me.kind === 'human' ? <PendingDeletions /> : null}

      {invitations.length > 0 ? <Invitations invitations={invitations} onChanged={() => void reload()} /> : null}
    </>
  );
}

function Invitations({ invitations, onChanged }: { invitations: ReceivedInvitation[]; onChanged(): void }) {
  const { t, date, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function answer(invitation: ReceivedInvitation, accept: boolean) {
    setBusy(invitation.id);
    try {
      if (accept) {
        const projectId = await api.acceptInvitation(invitation.id);
        if (invitation.for !== null) {
          // 내 AI 팀원이 들어간 것이다. 나는 그 프로젝트의 구성원이 아닐 수 있으므로 화면을 옮기지 않고 목록만 새로 읽는다.
          toast(t('projects.invitation.acceptedFor', { agent: invitation.for.displayName, project: invitation.projectName }));
        } else {
          toast(t(invitation.role === 'owner' ? 'projects.transfer.accepted' : 'projects.invitation.accepted', { project: invitation.projectName }));
          navigate(`/projects/${projectId}`);
          return;
        }
      } else {
        await api.declineInvitation(invitation.id);
        toast(t('projects.invitation.declined'));
      }
    } catch (error) {
      // 그사이 취소됐거나 만료된 초대는 권한 없음으로 돌아온다.
      toast(error instanceof ApiError && error.code === 'forbidden' ? t('projects.invitation.gone') : errorText(error));
    } finally {
      setBusy(null);
    }
    onChanged();
  }

  return (
    <Panel id="invited-title" title={t('projects.invitations')} note={t('projects.count', { count: invitations.length })} flush>
      <Rows>
        {invitations.map((invitation) => (
          <Row
            key={invitation.id}
            lead={<Glyph name={invitation.projectName} ghost />}
            title={invitation.projectName}
            // 내가 책임지는 AI 팀원에게 온 초대는 누구에게 온 것인지를 먼저 적는다. 수락하면 내가 아니라 그 AI 팀원이 들어간다.
            sub={t(invitation.for !== null ? 'projects.invitation.forAgent' : invitation.role === 'owner' ? 'projects.transfer.detail' : 'projects.invitation.detail', {
              agent: invitation.for?.displayName ?? '',
              inviter: personName(invitation.invitedBy, invitation.invitedByKind),
              role: t(`role.${invitation.role}` as MessageKey),
              date: date(invitation.expiresAt),
            })}
          >
            {invitation.for === null ? null : <Who name={invitation.for.displayName} kind="ai" none="" />}
            <Button disabled={busy !== null} aria-label={invitation.for === null ? undefined : t('projects.invitation.decline.for', { agent: invitation.for.displayName })} onClick={() => void answer(invitation, false)}>
              {t('projects.invitation.decline')}
            </Button>
            <Button variant="turn" disabled={busy !== null} aria-label={invitation.for === null ? undefined : t('projects.invitation.accept.for', { agent: invitation.for.displayName })} onClick={() => void answer(invitation, true)}>
              {t('projects.invitation.accept')}
            </Button>
          </Row>
        ))}
      </Rows>
    </Panel>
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
    <Panel id="create-title" title={t('create.title')} note={t('create.hint')}>
      <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)} noValidate>
        <Field label={t('create.name')} htmlFor={nameId} error={error}>
          <Input id={nameId} name="name" value={name} maxLength={120} autoComplete="off" autoFocus placeholder={t('create.name.placeholder')} aria-invalid={error !== null} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t('create.timeZone')} htmlFor={zoneId} hint={t('create.timeZone.hint')}>
          <Select id={zoneId} name="timeZone" value={timeZone} onChange={(event) => setTimeZone(event.target.value)}>
            {zones.map((zone) => (
              <option key={zone}>{zone}</option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" type="submit" disabled={busy}>
            {t('create.submit')}
          </Button>
          <Button onClick={onCancel} disabled={busy}>
            {t('create.cancel')}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** 초대받을 때 알려 줄 내 계정 코드. 초대는 이메일이 아니라 이 코드로 대상을 정한다. */
export function AccountCode({ me }: { me: Me }) {
  const { t } = useI18n();
  const copy = useCopyCode(me);
  return (
    <Panel id="code-title" title={t('account.code')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Code>{me.id}</Code>
        <Button onClick={() => void copy()}>{t('account.code.copy')}</Button>
      </div>
      <p className="mt-2">{t('account.code.hint')}</p>
    </Panel>
  );
}

/** 내 계정 코드를 복사하고 결과를 알린다. */
export function useCopyCode(me: Me): () => Promise<void> {
  const { t } = useI18n();
  const toast = useToast();
  return async () => {
    try {
      await navigator.clipboard.writeText(me.id);
      toast(t('account.code.copied'));
    } catch {
      toast(t('account.code.copyFailed'));
    }
  };
}
