import { useState } from 'react';
import { useConfirm, useToast } from './feedback.js';
import { api, type MockLimits, type MockStatus, type TaskDetail } from './lib/api.js';
import { useI18n } from './lib/i18n.js';
import { useKeptLoad, useLoad } from './lib/load.js';
import type { MessageKey } from './lib/messages.js';
import { useRevisit } from './lib/revisit.js';
import { Button } from './ui/Button.js';
import { Checkbox } from './ui/Checkbox.js';
import { Field } from './ui/Field.js';
import { Input } from './ui/Input.js';
import { Panel } from './ui/Panel.js';
import { Tag } from './ui/Tag.js';
import { Text } from './ui/Text.js';

export function MockSettings({ project, onChanged }: { project: string; onChanged(): Promise<void> }) {
  const { result, reload } = useLoad(() => api.mockSettings(project), project);
  const { t, errorText } = useI18n();
  if (result.state === 'loading') return null;
  if (result.state === 'error') return <Text tone="stop">{errorText(result.error)}</Text>;
  return (
    <Panel id="mock-settings" title={t('mock.title')}>
      <Limits key={result.data.version} limits={result.data} project={project} refresh={() => Promise.all([reload(), onChanged()])} />
    </Panel>
  );
}

const fields = [
  ['parallelism', 1000],
  ['minutes', 10080],
  ['daily', 100000],
] as const;
function Limits({ project, limits, refresh }: { project: string; limits: MockLimits; refresh(): Promise<unknown> }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const [enabled, setEnabled] = useState(limits.enabled);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setBusy(true);
        try {
          await api.configureMock(project, limits.version, {
            enabled,
            ...Object.fromEntries(fields.map(([key]) => [key, enabled ? Number(data.get(key)) : limits[key]])),
          });
          toast(t('mock.saved'));
        } catch (error) {
          toast(errorText(error));
        } finally {
          await refresh();
          setBusy(false);
        }
      }}
    >
      <Checkbox checked={enabled} onChange={(e) => setEnabled(e.target.checked)} hint={t('mock.hint')}>
        {t('mock.enable')}
      </Checkbox>
      {enabled ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {fields.map(([key, max]) => (
            <Field key={key} label={t(`mock.${key}`)} htmlFor={`mock-${key}`}>
              <Input id={`mock-${key}`} name={key} type="number" inputMode="numeric" required min={1} max={max} defaultValue={limits[key] ?? ''} />
            </Field>
          ))}
        </div>
      ) : null}
      {enabled || limits.enabled ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text tone="quiet" size="sm">
            {t(limits.enabled ? 'mock.reset' : 'mock.zone')}
          </Text>
          <Button type="submit" disabled={busy}>
            {t('mock.save')}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function MockRun({ task }: { task: TaskDetail }) {
  const { data, reload, result } = useKeptLoad(() => api.mockStatus(task.id), task.id);
  const { t, dateTime, errorText } = useI18n();
  const { ask, dialog } = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useRevisit(() => void reload(), data?.run && ['claimed', 'running', 'stopping', 'queued'].includes(data.run.state) ? 2000 : undefined);
  const run = data?.run;
  if (!run) return result.state === 'error' ? <Text tone="stop">{t('mock.unavailable')}</Text> : null;

  async function change(value: MockStatus, action: 'allow' | 'stop' | 'confirm') {
    if (
      action === 'confirm' &&
      !(await ask({ title: t('mock.confirm'), body: t('mock.verify', { device: value.device ?? '' }), action: t('mock.confirm'), danger: true }))
    )
      return;
    setBusy(true);
    try {
      await api.controlMock(task.id, task.version, { action, runId: value.runId, state: value.state });
    } catch (error) {
      toast(errorText(error));
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const reason = (key: string) => t(`mock.reason.${key}` as MessageKey);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Text strong>{t('mock.title')}</Text>
        <span role="status">
          <Tag tone={run.state === 'check' ? 'turn' : run.state === 'stopped' ? 'stop' : 'neutral'}>{t(`mock.state.${run.state}`)}</Tag>
        </span>
        {run.canStop ? (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void change(run, 'stop')}>
            {t('mock.stop')}
          </Button>
        ) : null}
        {run.canAllow ? (
          <Button size="sm" disabled={busy} onClick={() => void change(run, 'allow')}>
            {t('mock.allow')}
          </Button>
        ) : null}
        {run.canConfirm ? (
          <Button size="sm" disabled={busy} onClick={() => void change(run, 'confirm')}>
            {t('mock.confirm')}
          </Button>
        ) : null}
        {run.history.length ? (
          <Button size="sm" variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {t('mock.history')}
          </Button>
        ) : null}
      </div>
      {result.state === 'error' ? <Text tone="stop">{t('mock.unavailable')}</Text> : null}
      {run.state === 'off' && !run.canAllow ? (
        <Text tone="quiet" size="sm">
          {t('mock.require')}
        </Text>
      ) : null}
      {run.device || run.reason ? (
        <Text tone="quiet" size="sm">
          {[run.device, run.reason && reason(run.reason)].filter(Boolean).join(', ')}
        </Text>
      ) : null}
      {expanded ? (
        <ol className="flex flex-col gap-1">
          {run.history.map((item, index) => (
            <li key={index}>
              <Text tone="quiet" size="sm">
                {[dateTime(item.at), item.actor, item.device, t(`mock.state.${item.state}`), reason(item.reason)].filter(Boolean).join(', ')}
              </Text>
            </li>
          ))}
        </ol>
      ) : null}
      {dialog}
    </div>
  );
}
