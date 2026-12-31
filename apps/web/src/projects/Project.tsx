import { Clock } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { LoadState, useConfirm, useToast } from '../feedback.js';
import { api, ApiError, type GrantableRole, type Me, type Member, type ProjectDetail, type Role, type SentInvitation } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import type { MessageKey } from '../lib/messages.js';
import { useLoad } from '../lib/load.js';
import { shapeOf, usePersonName } from '../lib/people.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { Who } from '../ui/Avatar.js';
import { Button } from '../ui/Button.js';
import { Field } from '../ui/Field.js';
import { Input, Select } from '../ui/Input.js';
import { EmptyNote } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { Table, TableCell, TableRow } from '../ui/Table.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** 그 역할이 줄 수 있는 역할. 소유자는 팀장과 팀원을, 팀장은 팀원만 정한다. */
function grantable(role: Role): GrantableRole[] {
  if (role === 'owner') return ['admin', 'member'];
  if (role === 'admin') return ['member'];
  return [];
}

/** 구성원과 초대. 프로젝트 설정의 구성원 탭에서 그린다. */
export function Members({ me, project, onChanged }: { me: Me; project: ProjectDetail; onChanged(): Promise<void> }) {
  const { t, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  // 보낸 초대는 소유자와 팀장만 볼 수 있다.
  const { result, reload: reloadSent } = useLoad(
    async () => (grantable(project.role).length > 0 ? api.sentInvitations(project.id) : []),
    `${project.id}:${project.role}`,
  );
  const roles = grantable(project.role);
  const editable = project.state === 'active';
  const canAddAgent = me.kind === 'human' && editable && roles.length > 0;
  const agents = useLoad(async () => (canAddAgent ? api.agents() : []), `${me.id}:${project.id}:${canAddAgent}`);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const sent: SentInvitation[] = result.state === 'ready' ? result.data : [];
  const reload = async () => {
    await Promise.all([onChanged(), reloadSent(), agents.reload()]);
  };

  /** 변경 한 건을 보내고 화면을 새로 읽는다. 그사이 바뀌었으면 알리고 최신 내용을 보여 준다. */
  async function change(run: () => Promise<unknown>, done: string, after?: () => void) {
    setBusy(true);
    try {
      await run();
      toast(done);
      // 역할을 바꾸거나 구성원을 내보내거나 내가 나가면 처리할 수 있는 것이 달라진다. 위쪽 줄의 내 결정함 개수를 다시 읽는다.
      decisionsChanged();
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

  const memberIds = new Set(project.members.map((member) => member.id));
  const available = agents.result.state === 'ready' ? agents.result.data.filter((agent) => !agent.disabled && !memberIds.has(agent.id)) : [];
  const chosen = available.find((agent) => agent.id === selected);
  const selectId = useId();

  function addAgentForm() {
    if (!canAddAgent) return null;
    if (agents.result.state !== 'ready') return <LoadState result={agents.result} retry={() => void agents.reload()} />;
    if (agents.result.data.length === 0) return null;
    if (available.length === 0) return <Text tone="faint">{t('members.noAgent')}</Text>;

    // 이미 추가한 계정과도 이름이 겹칠 수 있어 내가 책임지는 전체 목록에서 센다.
    const counts = new Map<string, number>();
    for (const agent of agents.result.data) counts.set(agent.displayName, (counts.get(agent.displayName) ?? 0) + 1);
    const label = (agent: { id: string; displayName: string }) => {
      const name = personName(agent.displayName, 'agent');
      return counts.get(agent.displayName) === 1 ? name : `${name} [${agent.id.slice(0, 8)}]`;
    };

    return (
      <Field label={t('members.addAgent')} htmlFor={selectId} hint={t('members.addAgentHint')}>
        <div className="flex w-full items-center gap-3">
          <div className="min-w-0 flex-1">
            <Select id={selectId} disabled={busy} value={chosen?.id ?? ''} onChange={(event) => setSelected(event.target.value)}>
              <option value="">{t('members.pickAgent')}</option>
              {available.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {label(agent)}
                </option>
              ))}
            </Select>
          </div>
          <Button
            disabled={busy || !chosen}
            onClick={() => {
              if (!chosen) return;
              setSelected('');
              void change(() => api.addMyAgent(project.id, chosen.id, project.version), t('members.agentAdded', { name: label(chosen) }));
            }}
          >
            {t('members.add')}
          </Button>
        </div>
      </Field>
    );
  }

  const canManage = (member: Member) => editable && member.id !== me.id && member.role !== 'owner' && roles.includes(member.role as GrantableRole);
  // AI 팀원은 팀원 역할만 가진다. 역할을 고르는 칸과 소유권 넘기기를 보이지 않는다. 서버도 같은 것을 거절한다.
  const isAgent = (member: Member) => member.kind === 'agent';

  async function remove(member: Member) {
    const ok = await ask({
      title: t('members.remove.title', { name: personName(member.displayName, member.kind) }),
      body: t('members.remove.body'),
      action: t('members.remove'),
      danger: true,
    });
    if (ok) await change(() => api.removeMember(project.id, member.id, project.version), t('members.removed', { name: personName(member.displayName, member.kind) }));
  }

  /** 소유권을 넘기겠다고 요청한다. 받는 사람이 수락해야 바뀐다. */
  async function transfer(member: Member) {
    const ok = await ask({
      title: t('members.transfer.title', { name: member.displayName }),
      body: t('members.transfer.body'),
      action: t('members.transfer'),
      danger: true,
    });
    if (ok) await change(() => api.offerOwnership(project.id, member.id, project.version), t('members.transfer.sent', { name: member.displayName }));
  }

  async function leave() {
    const ok = await ask({ title: t('members.leave.title'), body: t('members.leave.body'), action: t('members.leave'), danger: true });
    if (ok) await change(() => api.leave(project.id, project.version), t('members.left'), () => navigate('/'));
  }

  return (
    <>
      <Panel id="members-title" title={t('members.title')} note={t('members.count', { count: project.members.length })} action={<Button href={`/projects/${project.id}/team`} size="sm" onClick={onLinkClick}>{t('persona.title')}</Button>} footer={addAgentForm()} flush>
        <Table
          columns={[
            { key: 'name', label: t('members.name') },
            { key: 'role', label: t('members.role') },
            { key: 'manage', label: t('members.manage'), hidden: true, end: true },
          ]}
        >
          {project.members.map((member) => (
            <TableRow key={member.id}>
              <TableCell>
                <Who name={member.displayName} kind={shapeOf(member.kind)} none="" />
                {member.id === me.id ? <Tag tone="line">{t('members.me')}</Tag> : null}
              </TableCell>
              <TableCell>
                {isAgent(member) ? (
                  // 역할 아래에 책임지는 사람을 적는다. 좁은 화면에서 옆으로 나란히 두면 이름이 글자마다 끊긴다.
                  <div className="flex flex-col items-start gap-1 py-1">
                    <Tag>{t('members.agent')}</Tag>
                    <Text tone="faint" size="xs">
                      {member.managedBy === null ? t('members.managedBy.none') : t('members.managedBy', { name: member.managedBy.displayName })}
                    </Text>
                  </div>
                ) : canManage(member) ? (
                  <Select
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
                  </Select>
                ) : (
                  <Tag>{t(`role.${member.role}` as MessageKey)}</Tag>
                )}
              </TableCell>
              <TableCell end>
                {editable && project.role === 'owner' && member.id !== me.id && !isAgent(member) ? (
                  <Button variant="quiet" disabled={busy} onClick={() => void transfer(member)}>
                    {t('members.transfer')}
                  </Button>
                ) : null}
                {canManage(member) ? (
                  <Button variant="quiet" disabled={busy} onClick={() => void remove(member)}>
                    {t('members.remove')}
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </Table>
      </Panel>

      {roles.length > 0 && editable ? (
        <InviteForm projectId={project.id} roles={roles} onSent={() => void reload()} />
      ) : null}

      {roles.length > 0 ? (
        <SentInvitations
          invitations={sent}
          // 팀장은 자기가 줄 수 있는 역할의 초대만, 소유권 이전 요청은 소유자만 취소할 수 있다.
          canCancel={(invitation) => editable && (invitation.role === 'owner' ? project.role === 'owner' : roles.includes(invitation.role))}
          busy={busy}
          onCancel={(invitation) => void change(() => api.cancelInvitation(invitation.id), t('sent.canceled'))}
        />
      ) : null}

      {/* 나갈 수 있는지는 서버가 알려 준다(소유자와 AI 팀원은 나갈 수 없다). 화면이 역할이나 계정의 종류로 스스로 판단하지 않는다. */}
      {!project.canLeave ? null : (
        <div>
          <Button variant="quietDanger" disabled={busy} onClick={() => void leave()}>
            {t('members.leave')}
          </Button>
        </div>
      )}
      {dialog}
    </>
  );
}

function InviteForm({ projectId, roles, onSent }: { projectId: string; roles: GrantableRole[]; onSent(): void }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const accountId = useId();
  const roleId = useId();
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
      // AI 팀원을 팀장으로 초대한 것처럼 서버가 사유를 알려 준 거절은 그 사유를 보인다. 그 밖의 형식 오류는 계정 코드를 확인하라고 알린다.
      const reasoned = failure instanceof ApiError && failure.message.startsWith('project.');
      setError(failure instanceof ApiError && failure.code === 'invalid_request' && !reasoned ? t('invite.invalid') : errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel id="invite-title" title={t('invite.title')}>
      <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)} noValidate>
        <Field label={t('invite.account')} htmlFor={accountId} hint={t('invite.account.hint')} error={error}>
          <Input id={accountId} code name="accountId" value={account} autoComplete="off" spellCheck={false} placeholder={t('invite.account.placeholder')} aria-invalid={error !== null} onChange={(event) => setAccount(event.target.value)} />
        </Field>
        <Field label={t('invite.role')} htmlFor={roleId}>
          <Select id={roleId} name="role" value={role} onChange={(event) => setRole(event.target.value as GrantableRole)}>
            {roles.map((item) => (
              <option key={item} value={item}>
                {t(`role.${item}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <Button variant="primary" type="submit" disabled={busy}>
            {t('invite.submit')}
          </Button>
        </div>
      </form>
    </Panel>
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
  const personName = usePersonName();
  return (
    <Panel id="sent-title" title={t('sent.title')} note={t('sent.note')} flush>
      {invitations.length === 0 ? (
        <EmptyNote>{t('sent.empty')}</EmptyNote>
      ) : (
        <Rows>
          {invitations.map((invitation) => (
            <Row
              key={invitation.id}
              lead={<Clock className="size-4 flex-none" aria-hidden="true" />}
              title={personName(invitation.account.displayName, invitation.account.kind)}
              sub={t(invitation.role === 'owner' ? 'sent.transfer' : 'sent.detail', {
                role: t(`role.${invitation.role}` as MessageKey),
                inviter: personName(invitation.invitedBy, invitation.invitedByKind),
                date: date(invitation.expiresAt),
              })}
            >
              {canCancel(invitation) ? (
                <Button variant="quiet" disabled={busy} onClick={() => onCancel(invitation)}>
                  {t('sent.cancel')}
                </Button>
              ) : null}
            </Row>
          ))}
        </Rows>
      )}
    </Panel>
  );
}
