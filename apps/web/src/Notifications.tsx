import { Bell } from 'lucide-react';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { LoadState } from './feedback.js';
import { api, ApiError, type TaskNotice } from './lib/api.js';
import { reopenNotice, useDecisionVersion } from './lib/decisions.js';
import { useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import { useRevisit } from './lib/revisit.js';
import { navigate, usePath } from './lib/router.js';
import { FIELD } from './tasks/fields.js';
import { BriefRow, BriefRows } from './ui/Brief.js';
import { Button } from './ui/Button.js';
import { Count } from './ui/Count.js';
import { Dialog } from './ui/Dialog.js';
import { Note } from './ui/Note.js';
import { useNarrow } from './ui/screen.js';
import { Sheet } from './ui/Sheet.js';
import { Text } from './ui/Text.js';

const PAGE_SIZE = 50;

export function Notifications() {
  const { t } = useI18n();
  const path = usePath();
  const version = useDecisionVersion();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [refresh, setRefresh] = useState(0);
  useRevisit(() => setRefresh((value) => value + 1), 60_000);
  useEffect(() => {
    const online = () => setRefresh((value) => value + 1);
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);
  useEffect(() => {
    if (open) return;
    let current = true;
    api.notificationCount().then((value) => {
      if (current) setCount(value);
    }, () => {
      // 연결이 잠깐 끊겨도 마지막으로 확인한 개수를 유지한다.
    });
    return () => { current = false; };
  }, [open, path, version, refresh]);
  const label = count ? t('alerts.count', { count }) : t('shell.alerts');
  return (
    <>
      <Button variant="quiet" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} aria-live="polite" aria-atomic="true" onClick={() => setOpen(true)}>
        <Bell className="size-4" aria-hidden="true" />
        {count > 0 ? <Count value={count} on /> : null}
      </Button>
      {open ? <NotificationList onClose={() => setOpen(false)} onCount={setCount} refresh={refresh} /> : null}
    </>
  );
}

function NotificationList({ onClose, onCount, refresh }: { onClose(): void; onCount(value: number): void; refresh: number }) {
  const { t, dateTime } = useI18n();
  const narrow = useNarrow();
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<'gone' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const problem = useRef<HTMLDivElement>(null);
  const { result, reload } = useLoad(() => api.notifications(offset), String(offset));
  const lastRefresh = useRef(refresh);
  useEffect(() => {
    if (refresh !== lastRefresh.current) void reload();
    lastRefresh.current = refresh;
  }, [refresh, reload]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (result.state !== 'ready') return;
    onCount(result.data.count);
    // 다른 탭에서 읽어 마지막 쪽이 사라지면 남은 마지막 쪽을 다시 읽는다.
    if (offset > 0 && result.data.count <= offset) {
      setOffset(Math.max(0, Math.floor((result.data.count - 1) / PAGE_SIZE) * PAGE_SIZE));
    }
  }, [offset, result, onCount]);

  function changePage(next: number) {
    setError(null);
    setOffset(next);
  }

  async function openNotice(event: MouseEvent<HTMLAnchorElement>, item: TaskNotice) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (busy) return;
    const path = event.currentTarget.pathname;
    setBusy(true);
    setError(null);
    try {
      await api.readNotification(item.id);
      if (!active.current) return;
      onClose();
      // 같은 화면에서 작성 중인 답변이나 작업 결과를 잃지 않는다.
      if (path === window.location.pathname) reopenNotice();
      else navigate(path);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('main')?.focus());
    } catch (cause) {
      if (!active.current) return;
      setError(cause instanceof ApiError && cause.status === 403 ? 'gone' : 'failed');
      setBusy(false);
      requestAnimationFrame(() => problem.current?.focus());
      await reload();
    }
  }

  const data = result.state === 'ready' ? result.data : null;
  const title = data?.count ? t('alerts.title', { count: data.count }) : t('shell.alerts');
  const content = (
    <div className="flex min-w-0 flex-col gap-2" aria-busy={busy}>
      {error ? (
        <div ref={problem} tabIndex={-1}>
          <Note tone="stop">{t(`alerts.${error}`)}</Note>
        </div>
      ) : null}
      {result.state !== 'ready' ? <LoadState result={result} retry={() => void reload()} /> : result.data.items.length === 0 ? (
        <Text>{t('shell.alerts.empty')}</Text>
      ) : (
        <BriefRows>
          {result.data.items.map((item) => (
            <BriefRow
              key={item.id}
              title={item.title}
              end=""
              state={{
                tone: 'turn', name: t(`alerts.${item.kind}`), source: dateTime(item.at),
                detail: item.kind === 'request'
                  ? [...item.changeFields.map((field) => t(FIELD[field] ?? 'history.field.other')), item.project].join(', ')
                  : item.project,
              }}
              href={item.decisionId === null ? `/projects/${item.projectId}/tasks/${item.taskId}` : `/decisions/${item.decisionId}`}
              onNavigate={(event) => void openNotice(event, item)}
            />
          ))}
        </BriefRows>
      )}
      {data && (offset > 0 || data.count > PAGE_SIZE) ? (
        <div className="flex justify-between gap-2">
          <Button disabled={!offset} onClick={() => changePage(offset - PAGE_SIZE)}>{t('alerts.prev')}</Button>
          <Button disabled={offset + PAGE_SIZE >= data.count} onClick={() => changePage(offset + PAGE_SIZE)}>{t('alerts.next')}</Button>
        </div>
      ) : null}
    </div>
  );
  return narrow ? (
    <Sheet open title={title} close={t('sheet.close')} onClose={onClose}>{content}</Sheet>
  ) : (
    <Dialog open dismiss title={title} onClose={onClose} actions={<Button onClick={onClose}>{t('sheet.close')}</Button>}>{content}</Dialog>
  );
}
