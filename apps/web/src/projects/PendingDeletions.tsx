import { useEffect, useState } from 'react';
import { LoadState, useToast } from '../feedback.js';
import { api, ApiError, type PendingDeletion } from '../lib/api.js';
import { decisionsChanged } from '../lib/decisions.js';
import { useI18n } from '../lib/i18n.js';
import { useLoad } from '../lib/load.js';
import { useRevisit } from '../lib/revisit.js';
import { navigate } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { Text } from '../ui/Text.js';

export function PendingDeletions() {
  const { t, lang } = useI18n();
  const { result, reload } = useLoad(api.pendingDeletions, 'deletions');
  useRevisit(() => void reload());
  // 30일은 브라우저 타이머 한도를 넘는다. 가까운 기한에 맞춰 서버에서 다시 확인한다.
  useEffect(() => {
    if (result.state !== 'ready' || !result.data.length) return;
    const end = Math.min(...result.data.map((item) => Date.parse(item.undoUntil)));
    const timer = window.setTimeout(() => void reload(), Math.max(1000, Math.min(86_400_000, end - Date.now() + 1)));
    return () => window.clearTimeout(timer);
  }, [result, reload]);
  if (result.state === 'loading' || (result.state === 'ready' && !result.data.length)) return null;
  const format = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'long' });
  return (
    <Panel id="pending-deletions" title={t('deletion.pending')} flush footer={<Text>{t('deletion.undoHint')} {t('deletion.retain')}</Text>}>
      {result.state === 'error' ? <LoadState result={result} retry={() => void reload()} /> : (
        <Rows>
          {result.data.map((item) => (
            <Row key={item.id} wrap title={item.name} sub={
              <span className="flex flex-col gap-1">
                <span>{t(item.priorState === 'archived' ? 'deletion.priorArchived' : 'deletion.priorActive')}</span>
                <span>{t('deletion.requested', { at: format.format(new Date(item.requestedAt)) })}</span>
                <Text tone="text" strong>{t('deletion.until', { at: format.format(new Date(item.undoUntil)) })}</Text>
              </span>
            }>
              <Undo key={item.version} item={item} reload={reload} />
            </Row>
          ))}
        </Rows>
      )}
    </Panel>
  );
}

function Undo({ item, reload }: { item: PendingDeletion; reload(): Promise<void> }) {
  const { t, errorText } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [operationId] = useState(() => crypto.randomUUID());
  async function undo() {
    if (busy) return;
    setBusy(true);
    try {
      await api.undoDeletion(item, operationId);
      decisionsChanged();
      navigate(`/projects/${item.id}`);
      toast(t('deletion.undone'));
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 409)) {
        toast(t('deletion.gone'));
        await reload();
      } else toast(errorText(error));
      setBusy(false);
    }
  }
  return <Button disabled={busy} aria-label={t('deletion.undoName', { name: item.name })} onClick={() => void undo()}>{t('deletion.undo')}</Button>;
}
