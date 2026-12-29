import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { Step, TaskDetail } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { stripHidden } from '../lib/visible.js';
import { Button } from '../ui/Button.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { IconButton } from '../ui/IconButton.js';
import { Input, Select } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { useStepName } from './steps.js';

// 순서를 바꾸는 동안 되돌림의 대상은 순번 대신 단계 자체를 따라간다.
type Row = Omit<Step, 'backTo'> & { target: string };

export function FlowEditor({ task, busy, close, save }: { task: TaskDetail; busy: boolean; close(): void; save(steps: Step[]): void }) {
  const { t } = useI18n();
  const name = useStepName();
  const id = useId();
  const locked = task.flowLocked ?? task.stepPosition ?? 0;
  const [rows, setRows] = useState<Row[]>(() =>
    task.steps.map(({ backTo, ...step }) => ({
      ...step,
      label: name(step),
      target: backTo === null ? '' : task.steps[backTo - 1]!.key,
    })),
  );
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const focus = (index: number) =>
    requestAnimationFrame(() => {
      list.current?.querySelector<HTMLInputElement>(`#step-${index}`)?.focus();
    });
  function change(next: Row[]) {
    setError('');
    setRows(next);
  }
  function replace(index: number, patch: Partial<Row>) {
    change(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }
  function move(index: number, to: number) {
    const next = rows.slice();
    next.splice(to, 0, ...next.splice(index, 1));
    change(next);
    focus(to);
  }
  function add(shape: Step['shape']) {
    const next = rows.slice();
    const index = Math.max(locked, rows.length - 1);
    const previous = rows
      .slice(0, index)
      .reverse()
      .find((row) => row.shape === 'step');
    next.splice(index, 0, { key: crypto.randomUUID(), shape, label: '', target: shape === 'gate' ? (previous?.key ?? '') : '' });
    change(next);
    focus(index);
  }
  function submit() {
    const steps = rows.map(({ target, ...row }) => {
      const original = task.steps.find((s) => s.key === row.key);
      const label = original && name(original) === row.label.trim() ? original.label : row.label.trim();
      return { ...row, label, backTo: row.shape === 'gate' ? rows.findIndex((s) => s.key === target) + 1 : null };
    });
    const bad = steps.findIndex((s, i) => !s.label || steps.some((other, j) => j < i && other.label === s.label));
    if (bad >= 0) {
      setError(t('flow.names'));
      focus(bad);
      return;
    }
    if (
      steps[0]?.shape !== 'step' ||
      steps.at(-1)?.shape !== 'gate' ||
      steps.some((s, i) => s.backTo !== null && (!s.backTo || s.backTo > i))
    ) {
      setError(t('reason.task.flow_invalid'));
      return;
    }
    if (
      steps.length === task.steps.length &&
      steps.every((s, i) => s.key === task.steps[i]?.key && s.label === task.steps[i]?.label && s.backTo === task.steps[i]?.backTo)
    ) {
      setError(t('reason.task.no_changes'));
      return;
    }
    save(steps);
  }
  return (
    <Dialog
      open
      title={t('flow.edit')}
      onClose={() => {
        if (!busy) close();
      }}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            {t('confirm.cancel')}
          </Button>
          <Button disabled={busy} variant="primary" onClick={submit}>
            {t(locked ? 'flow.propose' : 'task.save')}
          </Button>
        </>
      }
    >
      <Text block>{t(locked ? 'flow.started' : 'flow.instructions')}</Text>
      {task.reviewRequired && <Note>{t('flow.required')}</Note>}
      <div ref={list} className="flex flex-col gap-4">
        {rows.map((row, index) => {
          const fixed = index < locked;
          const mandatory = row.key === 'review' || row.key === 'approve';
          const targets = rows.slice(0, index).filter((s) => s.shape === 'step');
          const invalid = row.shape === 'gate' && !targets.some((s) => s.key === row.target);
          const at = index + 1;
          return (
            <div key={row.key} className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center gap-2">
                <Text strong>{at}</Text>
                <Tag tone={row.shape === 'gate' ? 'turn' : 'neutral'}>{t(row.shape === 'gate' ? 'flow.kind.gate' : 'flow.kind.step')}</Tag>
                {fixed ? (
                  <Text>{row.label}</Text>
                ) : (
                  <div className="ml-auto flex gap-1">
                    <IconButton
                      label={t('flow.up', { at })}
                      disabled={busy || index <= locked || row.key === 'approve'}
                      onClick={() => move(index, index - 1)}
                    >
                      <ArrowUp className="size-4" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={t('flow.down', { at })}
                      disabled={busy || at === rows.length || rows[at]?.key === 'approve'}
                      onClick={() => move(index, index + 1)}
                    >
                      <ArrowDown className="size-4" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={t('flow.remove', { at })}
                      disabled={busy || mandatory || rows.length <= 2}
                      onClick={() => {
                        change(rows.filter((s) => s.key !== row.key));
                        focus(Math.min(index, rows.length - 2));
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </IconButton>
                  </div>
                )}
              </div>
              {!fixed && (
                <Input
                  id={`step-${index}`}
                  name={`step-${at}`}
                  autoComplete="off"
                  aria-label={t('flow.name', { at })}
                  value={row.label}
                  maxLength={40}
                  readOnly={mandatory}
                  disabled={busy}
                  placeholder={t('flow.name', { at })}
                  onChange={(e) => replace(index, { label: stripHidden(e.target.value) })}
                />
              )}
              {!fixed && row.shape === 'gate' && (
                <Field label={t('flow.return')} htmlFor={`${id}-back-${at}`} error={invalid ? t('flow.choose') : null}>
                  <Select
                    id={`${id}-back-${at}`}
                    disabled={busy}
                    aria-invalid={invalid}
                    value={invalid ? '' : row.target}
                    onChange={(e) => replace(index, { target: e.target.value })}
                  >
                    {invalid && (
                      <option value="" disabled>
                        {t('flow.choose')}
                      </option>
                    )}
                    {targets.map((s) => (
                      <option key={s.key} value={s.key}>
                        {rows.indexOf(s) + 1}. {s.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        {(['step', 'gate'] as const).map((shape) => (
          <Button size="sm" key={shape} disabled={busy || rows.length >= 50} onClick={() => add(shape)}>
            <Plus className="size-4" aria-hidden="true" />
            {t(shape === 'step' ? 'flow.addStep' : 'flow.addGate')}
          </Button>
        ))}
      </div>
      {error && <Note tone="stop">{error}</Note>}
    </Dialog>
  );
}
