import { Ellipsis, Plus } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { LoadState, useConfirm, useToast } from './feedback.js';
import { AI_TOOLS, type AiTool, aiToolLabel, enrollCommand, enrollmentProgress, suggestTool } from './lib/agents.js';
import { type AgentDevice, api, type IssuedEnrollment, type Me, type MyAgent, type OpenEnrollment } from './lib/api.js';
import { useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import { AiMark } from './ui/Avatar.js';
import { Button } from './ui/Button.js';
import { Card } from './ui/Card.js';
import { Code } from './ui/Code.js';
import { Dialog } from './ui/Dialog.js';
import { Field } from './ui/Field.js';
import { IconButton } from './ui/IconButton.js';
import { Input, Select } from './ui/Input.js';
import { Menu, MenuItem } from './ui/Menu.js';
import { Note } from './ui/Note.js';
import { Panel } from './ui/Panel.js';
import { Part } from './ui/Part.js';
import { Tag, type TagTone } from './ui/Tag.js';
import { Text } from './ui/Text.js';

/* 내 AI 팀원: 내가 책임지는 AI 팀원이 어느 서버에 붙어 있는지 보고, 서버를 붙이고 끊는다.
   - 서버를 붙일 때는 일회용 등록 코드를 만들어 그 서버의 터미널에 붙여 넣는다. 코드는 만든 그때 한 번만 보인다.
   - 코드는 이 창이 떠 있는 동안에만 컴포넌트의 상태에 있다. 창을 닫으면 지우고, 주소나 브라우저 저장소에는 넣지 않는다.
   - 누구의 AI인지, 붙이고 끊을 수 있는지는 서버가 판단한다. 책임지는 AI가 없으면 이 패널은 보이지 않는다. */

const STATE_TONE: Record<AgentDevice['state'], TagTone> = { live: 'ok', expired: 'turn', disconnected: 'line' };
/** 끊은 서버는 최근 것 몇 개만 보인다. */
const DISCONNECTED_SHOWN = 3;
/** 코드를 보이는 동안 서버가 붙었는지 다시 읽는 간격. */
const POLL_MS = 3000;

interface AttachTarget {
  agent: MyAgent;
  /** 다시 붙일 서버. 새 서버를 붙이면 null. */
  device: AgentDevice | null;
}

/** 내 설정의 패널. 책임지는 AI 팀원이 없거나 AI 팀원 계정으로 들어왔으면 아무것도 그리지 않는다. */
export function MyAgents({ me }: { me: Me }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const isPerson = me.kind === 'human';
  const { result, reload } = useLoad(async () => (isPerson ? api.agents() : []), me.id);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<AttachTarget | null>(null);

  if (!isPerson || result.state === 'loading') return null;
  if (result.state === 'error') {
    return (
      <Panel id="settings-agents-title" title={t('agents.title')}>
        <LoadState result={result} retry={() => void reload()} />
      </Panel>
    );
  }
  const agents = result.data;
  if (agents.length === 0) return null;

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      toast(done);
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      await reload();
    }
  }

  async function disconnect(device: AgentDevice) {
    const ok = await ask({ title: t('agents.disconnect.title', { name: device.name }), body: t('agents.disconnect.body'), action: t('agents.disconnect'), danger: true });
    if (ok) await run(() => api.disconnectDevice(device.id), t('agents.disconnected', { name: device.name }));
  }

  return (
    <Panel id="settings-agents-title" title={t('agents.title')} note={t('agents.count', { count: agents.length })}>
      <div className="flex flex-col gap-6">
        {agents.map((agent) => (
          <AgentPart
            key={agent.id}
            agent={agent}
            busy={busy}
            onAttach={(device) => setTarget({ agent, device })}
            onDisconnect={(device) => void disconnect(device)}
            onCancel={(enrollment) => void run(() => api.cancelEnrollment(enrollment.id), t('agents.code.canceled'))}
          />
        ))}
      </div>
      {target === null ? null : (
        <AttachDialog
          target={target}
          onClose={(attached) => {
            setTarget(null);
            if (attached !== null) toast(t('agents.attached', { name: attached }));
            void reload();
          }}
        />
      )}
      {dialog}
    </Panel>
  );
}

/** AI 팀원 한 명: 이름, 붙은 서버, 열린 코드, 끊은 서버. */
function AgentPart({ agent, busy, onAttach, onDisconnect, onCancel }: { agent: MyAgent; busy: boolean; onAttach(device: AgentDevice | null): void; onDisconnect(device: AgentDevice): void; onCancel(enrollment: OpenEnrollment): void }) {
  const { t, date, dateTime } = useI18n();
  const partId = useId();
  const connected = agent.devices.filter((device) => device.state !== 'disconnected');
  const gone = agent.devices.filter((device) => device.state === 'disconnected').sort((a, b) => (b.disconnectedAt ?? '').localeCompare(a.disconnectedAt ?? '')).slice(0, DISCONNECTED_SHOWN);

  return (
    <Part
      id={partId}
      title={agent.displayName}
      count={
        <>
          <AiMark />
          {agent.disabled ? <Tag tone="stop">{t('agents.disabled')}</Tag> : null}
        </>
      }
      action={
        agent.disabled ? null : (
          <Button disabled={busy} aria-label={t('agents.attachTo', { name: agent.displayName })} onClick={() => onAttach(null)}>
            <Plus className="size-4" aria-hidden="true" />
            {t('agents.attach')}
          </Button>
        )
      }
    >
      {agent.enrollments.map((enrollment) => (
        <Note
          key={enrollment.id}
          action={
            <Button disabled={busy} aria-label={t('agents.code.cancelOf', { name: enrollment.deviceName })} onClick={() => onCancel(enrollment)}>
              {t('agents.code.cancel')}
            </Button>
          }
        >
          {t('agents.code.open', { name: enrollment.deviceName, time: dateTime(enrollment.expiresAt) })}
        </Note>
      ))}
      {connected.length === 0 ? (
        <Text tone="faint" block>
          {t('agents.empty')}
        </Text>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2" aria-label={t('agents.devices', { name: agent.displayName })}>
          {connected.map((device) => (
            <li key={device.id} className="min-w-0">
              <DeviceCard device={device} busy={busy || agent.disabled} onReattach={() => onAttach(device)} onDisconnect={() => onDisconnect(device)} />
            </li>
          ))}
        </ul>
      )}
      {gone.length === 0 ? null : (
        <ul className="flex flex-col gap-1" aria-label={t('agents.gone', { name: agent.displayName })}>
          {gone.map((device) => (
            <li key={device.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Tag tone="line">{t('agents.state.disconnected')}</Tag>
              <Text tone="faint">{device.disconnectedAt === null ? device.name : t('agents.gone.item', { name: device.name, date: date(device.disconnectedAt) })}</Text>
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}

/** 붙어 있는 서버 한 대: 이름과 상태, 서버가 알려 준 호스트, 붙은 때, 마지막 사용, 토큰의 만료, 동작 메뉴. */
function DeviceCard({ device, busy, onReattach, onDisconnect }: { device: AgentDevice; busy: boolean; onReattach(): void; onDisconnect(): void }) {
  const { t, date, dateTime } = useI18n();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const fact = (label: string, value: string) => (
    <span className="flex min-w-0 items-baseline gap-1.5">
      {/* 이름은 줄어들지 않는다. 긴 호스트 이름이 와도 이름이 글자마다 끊기지 않고 값만 줄을 바꾼다. */}
      <span className="flex-none">
        <Text tone="faint" size="xs">
          {label}
        </Text>
      </span>
      <Text size="xs">{value}</Text>
    </span>
  );

  return (
    <Card>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <Text tone="text" size="base" strong>
              {device.name}
            </Text>
            <Tag tone={STATE_TONE[device.state]}>{t(`agents.state.${device.state}`)}</Tag>
          </span>
          <span className="flex flex-col gap-0.5">
            {fact(t('agents.host'), device.reportedHost === '' ? t('agents.host.none') : device.reportedHost)}
            {fact(t('agents.createdAt'), date(device.createdAt))}
            {fact(t('agents.lastSeenAt'), dateTime(device.lastSeenAt))}
            {device.tokenExpiresAt === null ? null : fact(t('agents.tokenExpiresAt'), date(device.tokenExpiresAt))}
          </span>
          {device.state === 'expired' ? (
            <Text tone="quiet" size="xs" block>
              {t('agents.expired.hint')}
            </Text>
          ) : null}
        </div>
        <div className="relative flex-none">
          <IconButton label={t('agents.menu', { name: device.name })} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={busy} onClick={() => setOpen((value) => !value)}>
            <Ellipsis className="size-4" aria-hidden="true" />
          </IconButton>
          {open ? (
            <Menu id={menuId} label={t('agents.menu', { name: device.name })} align="end" onClose={() => setOpen(false)}>
              <MenuItem
                onSelect={() => {
                  setOpen(false);
                  onReattach();
                }}
              >
                {t('agents.reattach')}
              </MenuItem>
              <MenuItem
                danger
                onSelect={() => {
                  setOpen(false);
                  onDisconnect();
                }}
              >
                {t('agents.disconnect')}
              </MenuItem>
            </Menu>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

type Step = { at: 'ask' } | { at: 'code'; issued: IssuedEnrollment & { code: string } } | { at: 'attached'; name: string } | { at: 'gone' };

/**
 * 서버를 붙이는 창. 이름을 받아(다시 붙이기면 묻기만 하고) 코드를 만들고, 붙여 넣을 명령과 코드를 한 번만 보인다.
 * 코드를 보이는 동안 목록을 다시 읽어, 그 서버가 붙으면 코드를 지우고 붙었다고 알린다.
 * onClose에는 붙은 서버의 이름을 넘긴다. 붙지 않고 닫았으면 null이다.
 */
function AttachDialog({ target, onClose }: { target: AttachTarget; onClose(attached: string | null): void }) {
  const { t, dateTime, errorText } = useI18n();
  const toast = useToast();
  const nameId = useId();
  const formId = useId();
  const toolId = useId();
  const { agent, device } = target;
  const [name, setName] = useState('');
  const [tool, setTool] = useState<AiTool | null>(() => suggestTool(agent.displayName));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toolMissing, setToolMissing] = useState(false);
  // 코드의 원문은 여기에만 있다. 다른 단계로 넘어가거나 창이 닫히면 이 상태와 함께 사라진다.
  const [step, setStep] = useState<Step>({ at: 'ask' });
  const issued = step.at === 'code' ? step.issued : null;
  const deviceId = device?.id ?? null;

  useEffect(() => {
    if (issued === null) return;
    let stopped = false;
    const check = async () => {
      try {
        const agents = await api.agents();
        if (stopped) return;
        const progress = enrollmentProgress(agents.find((item) => item.id === agent.id), issued, deviceId);
        if (progress === 'attached') setStep({ at: 'attached', name: issued.deviceName });
        else if (progress === 'gone') setStep({ at: 'gone' });
      } catch {
        // 한 번 읽지 못한 것은 넘긴다. 다음 차례에 다시 읽는다.
      }
    };
    const timer = window.setInterval(() => void check(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [issued, agent.id, deviceId]);

  async function create(event?: FormEvent) {
    event?.preventDefault();
    const trimmed = name.trim();
    if (device === null && trimmed === '') {
      setError(t('reason.agent.device_name'));
      return;
    }
    if (tool === null) {
      setToolMissing(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.createEnrollment(agent.id, device === null ? { name: trimmed } : { deviceId: device.id });
      // 같은 요청이 두 번 처리된 응답에는 코드가 없다. 그 코드는 다시 볼 수 없으므로 새로 만들게 한다.
      if (created.code === undefined) setStep({ at: 'gone' });
      else setStep({ at: 'code', issued: { ...created, code: created.code } });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function cancelCode() {
    if (issued === null) return;
    setBusy(true);
    try {
      await api.cancelEnrollment(issued.id);
      toast(t('agents.code.canceled'));
      onClose(null);
    } catch (failure) {
      toast(errorText(failure));
      setBusy(false);
    }
  }

  async function copy(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(done);
    } catch {
      toast(t('agents.copyFailed'));
    }
  }

  if (step.at === 'attached') {
    return (
      <Dialog open title={t('agents.attached.title')} onClose={() => onClose(step.name)} actions={<Button variant="primary" autoFocus onClick={() => onClose(step.name)}>{t('agents.close')}</Button>}>
        <Note tone="ok" live>
          {t('agents.attached.body', { name: step.name, agent: agent.displayName })}
        </Note>
        <p>{t('agents.attached.next', { tool: aiToolLabel(tool ?? 'claude') })}</p>
      </Dialog>
    );
  }

  if (step.at === 'gone') {
    return (
      <Dialog open title={t('agents.gone.title')} onClose={() => onClose(null)} actions={<Button variant="primary" autoFocus onClick={() => onClose(null)}>{t('agents.close')}</Button>}>
        <Note live>{t('agents.gone.body')}</Note>
      </Dialog>
    );
  }

  if (step.at === 'code') {
    const command = enrollCommand(window.location.origin, device === null ? null : agent.id, tool ?? 'claude');
    return (
      <Dialog
        open
        title={t('agents.code.title', { name: step.issued.deviceName })}
        onClose={() => onClose(null)}
        actions={
          <>
            <Button variant="quiet" disabled={busy} onClick={() => void cancelCode()}>
              {t('agents.code.cancel')}
            </Button>
            <Button variant="primary" onClick={() => onClose(null)}>
              {t('agents.close')}
            </Button>
          </>
        }
      >
        <Note>{t('agents.code.once', { time: dateTime(step.issued.expiresAt) })}</Note>
        <Field label={t('agents.step.command')} hint={t('agents.step.command.hint')}>
          <span className="flex flex-col items-start gap-2">
            <Code>{command}</Code>
            <Button onClick={() => void copy(command, t('agents.command.copied'))}>{t('agents.command.copy')}</Button>
          </span>
        </Field>
        <Field label={t('agents.step.code')} hint={t('agents.step.code.hint')}>
          <span className="flex flex-col items-start gap-2">
            <Code>{step.issued.code}</Code>
            <Button autoFocus onClick={() => void copy(step.issued.code, t('agents.code.copied'))}>
              {t('agents.code.copy')}
            </Button>
          </span>
        </Field>
        <Text tone="faint" size="xs" block>
          {t('agents.step.after', { tool: aiToolLabel(tool ?? 'claude') })}
        </Text>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      title={device === null ? t('agents.attach.title', { agent: agent.displayName }) : t('agents.reattach.title', { name: device.name })}
      onClose={() => onClose(null)}
      actions={
        <>
          <Button disabled={busy} onClick={() => onClose(null)}>
            {t('confirm.cancel')}
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>
            {t('agents.code.create')}
          </Button>
        </>
      }
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(event) => void create(event)}>
        <p>{t(device === null ? 'agents.attach.body' : 'agents.reattach.body')}</p>
        {device === null ? (
          <Field label={t('agents.name')} htmlFor={nameId} hint={t('agents.name.hint')} error={error}>
            <Input id={nameId} name="device-name" value={name} maxLength={40} autoFocus autoComplete="off" spellCheck={false} placeholder={t('agents.name.placeholder')} aria-invalid={error !== null} onChange={(event) => setName(event.target.value)} />
          </Field>
        ) : error === null ? null : (
          <Note tone="stop">{error}</Note>
        )}
        <Field label={t('agents.tool')} htmlFor={toolId} hint={t(device === null ? 'agents.tool.hint' : 'agents.tool.hint.reattach')} error={toolMissing ? t('agents.tool.required') : null}>
          <Select id={toolId} name="ai-tool" value={tool ?? ''} aria-invalid={toolMissing} onChange={(event) => (setTool(event.target.value as AiTool), setToolMissing(false))}>
            {tool === null ? (
              <option value="" disabled>
                {t('agents.tool.choose')}
              </option>
            ) : null}
            {AI_TOOLS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}
