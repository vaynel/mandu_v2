import { ArrowDown, ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { api, type LinkedTask, type TaskDetail, type TaskStatus } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import type { MessageKey } from '../lib/messages.js';
import { onLinkClick } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { Card } from '../ui/Card.js';
import { Select } from '../ui/Input.js';
import { Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Part } from '../ui/Part.js';
import { type Status, StatusDot } from '../ui/StatusDot.js';
import { Text } from '../ui/Text.js';
import { TextLink } from '../ui/TextLink.js';

const DOT: Record<TaskStatus, Status> = { todo: 'todo', active: 'active', review: 'review', done: 'done', canceled: 'canceled' };

/**
 * 선행과 후속 업무. 선행 업무가 모두 끝나야 이 업무를 시작할 수 있다.
 * 왼쪽에서 오른쪽으로 먼저 끝나야 하는 업무, 이 업무, 이 업무를 기다리는 업무를 놓는다.
 */
export function Links({
  task,
  editable,
  busy,
  onLink,
  onUnlink,
}: {
  task: TaskDetail;
  editable: boolean;
  busy: boolean;
  onLink(predecessorId: string): void;
  onUnlink(predecessor: LinkedTask): void;
}) {
  const { t } = useI18n();
  const selectId = useId();
  const partId = useId();
  const [picked, setPicked] = useState('');
  // 시작 전인 업무에만 선행 업무를 새로 건다.
  const canAdd = editable && task.status === 'todo';
  const { result } = useLoad(async () => (canAdd ? api.tasks(task.projectId) : []), `${task.id}:${task.version}:${canAdd}`);
  const linked = new Set([task.id, ...task.predecessors.map((item) => item.id), ...task.successors.map((item) => item.id)]);
  const candidates = result.state === 'ready' ? result.data.filter((item) => !linked.has(item.id)) : [];
  const href = (id: string) => `/projects/${task.projectId}/tasks/${id}`;
  const waiting = task.predecessors.filter((item) => item.status !== 'done');

  const status = (value: TaskStatus) => (
    <span className="flex items-center gap-1.5">
      <StatusDot status={DOT[value]} />
      <Text tone="faint" size="xs">
        {t(`status.${value}` as MessageKey)}
      </Text>
    </span>
  );

  const column = (items: LinkedTask[], empty: MessageKey, removable: boolean) =>
    items.length === 0 ? (
      <Text tone="faint" block>
        {t(empty)}
      </Text>
    ) : (
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.id}>
            <Card>
              <div className="flex items-center gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <TextLink quiet href={href(item.id)} onClick={onLinkClick}>
                    {item.title}
                  </TextLink>
                  {status(item.status)}
                </div>
                {removable ? (
                  <Button variant="quiet" size="sm" disabled={busy} aria-label={t('task.links.removeOf', { title: item.title })} onClick={() => onUnlink(item)}>
                    {t('task.links.remove')}
                  </Button>
                ) : null}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    );

  const arrow = (
    <div className="flex flex-none justify-center md:mt-10">
      <Text tone="faint">
        <ArrowRight className="hidden size-4 md:block" aria-hidden="true" />
        <ArrowDown className="size-4 md:hidden" aria-hidden="true" />
      </Text>
    </div>
  );

  return (
    <Panel
      id="task-links-title"
      title={t('task.links.title')}
      note={waiting.length === 0 ? null : t('task.links.waiting', { count: waiting.length })}
      footer={
        canAdd ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (picked === '') return;
              onLink(picked);
              setPicked('');
            }}
          >
            <div className="min-w-0 flex-1">
              <Select id={selectId} aria-label={t('task.links.add.label')} value={picked} disabled={busy} onChange={(event) => setPicked(event.target.value)}>
                <option value="">{t('task.links.add.placeholder')}</option>
                {candidates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="submit" disabled={busy || picked === ''}>
              {t('task.links.add')}
            </Button>
          </form>
        ) : null
      }
    >
      <div className="flex flex-col gap-4">
        {/* 취소된 선행 업무는 저절로 풀리지 않는다. 책임자가 연결을 지우거나 그 업무를 다시 열어야 한다. */}
        {task.status === 'todo' && waiting.some((item) => item.status === 'canceled') ? <Note>{t('task.links.canceled')}</Note> : null}
        <div className="flex flex-col gap-3 md:flex-row md:items-start">
          <div className="min-w-0 md:flex-1">
            <Part id={`${partId}-before`} title={t('task.links.before')}>
              {column(task.predecessors, 'task.links.before.empty', editable && task.status !== 'done' && task.status !== 'canceled')}
            </Part>
          </div>
          {arrow}
          <div className="min-w-0 md:flex-1">
            <Part id={`${partId}-self`} title={t('task.links.self')}>
              <Card>
                <div className="flex flex-col gap-0.5">
                  <Text tone="text" size="base" strong>
                    {task.title}
                  </Text>
                  {status(task.status)}
                </div>
              </Card>
            </Part>
          </div>
          {arrow}
          <div className="min-w-0 md:flex-1">
            <Part id={`${partId}-after`} title={t('task.links.after')}>
              {column(task.successors, 'task.links.after.empty', false)}
            </Part>
          </div>
        </div>
      </div>
    </Panel>
  );
}
