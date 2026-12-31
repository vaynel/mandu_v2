import { useEffect, useState } from 'react';
import { LoadState, useConfirm, useToast } from '../feedback.js';
import { api, ApiError, type Me, type Person, type PersonaFields, type PersonaRevision, type PersonaSettings, type ProjectDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { shapeOf, usePersonName } from '../lib/people.js';
import { navigate, onLinkClick } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { Entries, Entry, Remark } from '../ui/Changes.js';
import { Checkbox } from '../ui/Checkbox.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { Input, Select, Textarea } from '../ui/Input.js';
import { EmptyNote, Note } from '../ui/Note.js';
import { PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Tabs } from '../ui/Tabs.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';

const fields = ['name', 'role', 'approach', 'decide', 'ask'] as const;
const lengths = { name: 60, role: 200, approach: 500, decide: 300, ask: 300 };
type Mode = 'role' | 'permissions';
type Target = { project: ProjectDetail; agent: string | null };

function useLabel(members: Person[]) {
  const name = usePersonName();
  return (person: Person) => {
    const label = name(person.displayName, person.kind);
    return members.some((m) => m.id !== person.id && m.displayName === person.displayName) ? `${label} (${person.id.slice(0, 8)})` : label;
  };
}

export function Personas({ me, project, reload }: { me: Me; project: ProjectDetail; reload(): Promise<void> }) {
  const { t } = useI18n();
  const { ask, dialog } = useConfirm();
  const agents = project.members.filter((m) => m.kind === 'agent' && (me.kind === 'human' || m.id === me.id));
  const label = useLabel(project.members);
  const [mode, setMode] = useState<Mode>('role');
  const [chosen, setChosen] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const agent = agents.find((a) => a.id === chosen) ?? agents[0];
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const mayLeave = async () =>
    !busy &&
    (!dirty ||
      (await ask({
        title: t('persona.discard'),
        body: t('persona.discardHint'),
        action: t('persona.leave'),
        danger: true,
      })));
  async function switchTo(next: Mode, id: string) {
    if (busy || (next === mode && agent?.id === id)) return;
    if (!(await mayLeave())) return;
    setDirty(false);
    setChosen(id);
    setMode(next);
  }
  return (
    <>
      <PageHead
        title={t('nav.team')}
        actions={
          <Button
            href={`/projects/${project.id}/settings/members`}
            onClick={(event) => {
              if (!dirty && !busy) return onLinkClick(event);
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              const path = event.currentTarget.pathname;
              void mayLeave().then((allowed) => {
                if (allowed) navigate(path);
              });
            }}
          >
            {t('project.tab.members')}
          </Button>
        }
      />
      <Tabs<Mode>
        id="personas"
        label={t('nav.team')}
        active={mode}
        onChange={(key) => void switchTo(key, agent?.id ?? '')}
        items={[
          { key: 'role', label: t('persona.title') },
          { key: 'permissions', label: t('persona.permissions') },
        ]}
      />
      <div role="tabpanel" id={`personas-${mode}-panel`} aria-labelledby={`personas-${mode}`} className="flex flex-col gap-4">
        {mode === 'role' && !agent ? (
          <EmptyNote>{t('persona.noAgent')}</EmptyNote>
        ) : (
          <Settings
            key={mode === 'role' ? agent?.id : mode}
            project={project}
            agent={mode === 'role' ? agent!.id : null}
            reload={reload}
            busy={busy}
            setBusy={setBusy}
            setDirty={setDirty}
            picker={
              mode === 'role' ? (
                <Field label={t('persona.agent')} htmlFor="persona-agent">
                  <Select id="persona-agent" value={agent?.id} disabled={busy} onChange={(e) => void switchTo('role', e.target.value)}>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {label(a)}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null
            }
          />
        )}
      </div>
      {dialog}
    </>
  );
}

type Props = Target & {
  picker: React.ReactNode;
  reload(): Promise<void>;
  busy: boolean;
  setBusy(value: boolean): void;
  setDirty(value: boolean): void;
};

function Settings(props: Props) {
  const { project, agent } = props;
  const { result, reload } = useLoad(() => api.personas(project.id, agent), project.id);
  if (result.state !== 'ready') return <LoadState result={result} retry={reload} />;
  const refresh = async () => {
    await Promise.all([props.reload(), reload()]);
    props.setDirty(false);
  };
  return <Editor key={result.data.version} {...props} reload={refresh} settings={result.data} />;
}

function Editor({ project, agent, settings, reload, picker, busy, setBusy, setDirty }: Props & { settings: PersonaSettings }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const { ask, dialog } = useConfirm();
  const label = useLabel(agent ? project.members : settings.members);
  const [selected, setSelected] = useState(() => settings.editors.map((editor) => editor.id));
  const [restricted, setRestricted] = useState(settings.restricted);
  const [error, setError] = useState<unknown>(null);
  const [invalid, setInvalid] = useState<string>();
  const editable = agent ? settings.canEdit : settings.canConfigure;
  const current = settings.history[0]?.fields;
  const conflict = error instanceof ApiError && error.code === 'version_conflict';
  async function clear() {
    const member = project.members.find((m) => m.id === agent);
    if (!agent || !member || !current || busy || conflict) return;
    const confirmed = await ask({
      title: t('persona.clearTitle', { name: label(member) }),
      body: t('persona.clearHint'),
      action: t('persona.clear'),
      danger: true,
    });
    if (confirmed) await commit(() => api.clearPersona(project.id, settings.version, agent), t('persona.cleared'));
  }
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    setError(null);
    if (agent) {
      const blank = fields.find((key) => !String(data.get(key) ?? '').trim());
      setInvalid(blank);
      if (blank) {
        form.querySelector<HTMLElement>(`[name="${blank}"]`)?.focus();
        return;
      }
      const read = (key: keyof PersonaFields) => String(data.get(key));
      const values = { name: read('name'), role: read('role'), approach: read('approach'), decide: read('decide'), ask: read('ask') };
      await commit(() => api.setPersona(project.id, settings.version, agent, values));
    } else {
      await commit(() => api.configurePersonas(project.id, settings.version, restricted, restricted ? selected : []));
    }
  }
  async function commit(update: () => Promise<unknown>, message = t('task.saved')) {
    setBusy(true);
    setError(null);
    try {
      await update();
      toast(message);
      await reload();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">
        <Panel id="persona-editor" title={t(agent ? 'persona.title' : 'persona.permissions')} note={editable ? null : t('persona.readOnly')}>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save(e.currentTarget);
            }}
          >
            {picker}
            <div className="flex flex-col gap-4" onChange={() => setDirty(true)}>
              {agent ? (
                <>
                  <Text block>{t('persona.hint')}</Text>
                  {editable ? (
                    fields.map((key) => {
                      const props = {
                        name: key,
                        id: `persona-${key}`,
                        autoComplete: 'off',
                        defaultValue: current?.[key] ?? '',
                        disabled: busy,
                        required: true,
                        maxLength: lengths[key],
                        'aria-invalid': invalid === key,
                        onChange: () => setInvalid(undefined),
                      };
                      return (
                        <Field key={key} label={t(`persona.${key}`)} htmlFor={`persona-${key}`} error={invalid === key ? t('persona.required') : null}>
                          {key === 'name' ? <Input {...props} /> : <Textarea {...props} rows={2} />}
                        </Field>
                      );
                    })
                  ) : current ? (
                    <Values values={current} />
                  ) : (
                    <Text>{t('persona.empty')}</Text>
                  )}
                </>
              ) : (
                <>
                  <Field label={t('persona.scope')} htmlFor="persona-policy" hint={t(restricted ? 'persona.selectedHint' : 'persona.allHint')}>
                    <Select
                      id="persona-policy"
                      value={restricted ? 'selected' : 'all'}
                      disabled={!editable || busy}
                      onChange={(e) => setRestricted(e.target.value === 'selected')}
                    >
                      <option value="all">{t('persona.all')}</option>
                      <option value="selected">{t('persona.selected')}</option>
                    </Select>
                  </Field>
                  {restricted
                    ? settings.members.map((member) => (
                        <Checkbox
                          key={member.id}
                          name="editor"
                          value={member.id}
                          disabled={!editable || busy}
                          checked={selected.includes(member.id)}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((ids) => (checked ? [...ids, member.id] : ids.filter((id) => id !== member.id)));
                          }}
                          hint={t(`role.${member.role}`)}
                        >
                          <Text tone="text" size="base">
                            {label(member)}
                          </Text>
                        </Checkbox>
                      ))
                    : null}
                </>
              )}
            </div>
            {error ? (
              <Note tone="stop" action={<Button onClick={() => void reload()}>{t('persona.reload')}</Button>}>
                {conflict ? t('persona.changed') : errorText(error)}
              </Note>
            ) : null}
            {editable ? (
              <div className="flex flex-wrap justify-end gap-2">
                {agent && current ? (
                  <Button variant="quietDanger" disabled={busy || conflict} onClick={() => void clear()}>
                    {t('persona.clear')}
                  </Button>
                ) : null}
                <Button type="submit" variant="primary" disabled={busy || conflict}>
                  {t(agent ? 'persona.save' : 'persona.configure')}
                </Button>
              </div>
            ) : null}
          </form>
        </Panel>
      </div>
      <History project={project} agent={agent} initial={settings.history} />
      {dialog}
    </div>
  );
}

function Values({ values }: { values: PersonaFields }) {
  const { t } = useI18n();
  return (
    <>
      {fields.map((key) => (
        <Remark key={key} by={t(`persona.${key}`)}>
          {values[key]}
        </Remark>
      ))}
    </>
  );
}

function History({ project, agent, initial }: Target & { initial: PersonaRevision[] }) {
  const { t, dateTime, errorText } = useI18n();
  const toast = useToast();
  const label = useLabel(project.members);
  const [visible, setRows] = useState(initial.slice(0, 10));
  const [more, setMore] = useState(initial.length > 10);
  const [opened, setOpened] = useState<PersonaRevision>();
  const [busy, setBusy] = useState(false);
  async function older() {
    setBusy(true);
    try {
      const next = await api.personas(project.id, agent, visible.at(-1)?.version);
      setRows([...visible, ...next.history.slice(0, 10)]);
      setMore(next.history.length > 10);
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      id="persona-history"
      title={t('wiki.history')}
      flush
      footer={
        more ? (
          <Button disabled={busy} onClick={() => void older()}>
            {t('persona.more')}
          </Button>
        ) : undefined
      }
    >
      {visible.length === 0 ? (
        <EmptyNote>{t('history.empty')}</EmptyNote>
      ) : (
        <Entries ordered>
          {visible.map((row) => (
            <Entry key={row.version} who={row.by.displayName} kind={shapeOf(row.by.kind)} at={row.at} time={dateTime(row.at)}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tag>{t('history.version', { version: row.version })}</Tag>
                {agent && !row.fields ? (
                  <Text>{t('persona.clear')}</Text>
                ) : (
                  <Button size="sm" onClick={() => setOpened(row)}>
                    {t('wiki.history.open')}
                  </Button>
                )}
              </div>
            </Entry>
          ))}
        </Entries>
      )}
      {opened ? (
        <Dialog
          open
          dismiss
          title={t('history.version', { version: opened.version })}
          onClose={() => setOpened(undefined)}
          actions={<Button onClick={() => setOpened(undefined)}>{t('tasks.add.close')}</Button>}
        >
          <Text>
            {label(opened.by)} / {dateTime(opened.at)}
          </Text>
          {opened.fields ? (
            <Values values={opened.fields} />
          ) : (
            <Remark by={t(opened.restricted ? 'persona.selected' : 'persona.all')}>
              {opened.restricted ? opened.editors?.map(label).join('\n') || t('persona.none') : t('persona.allHint')}
            </Remark>
          )}
        </Dialog>
      ) : null}
    </Panel>
  );
}
