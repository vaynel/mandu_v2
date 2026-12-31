import { useI18n } from './lib/i18n.js';
import { Tag } from './ui/Tag.js';

export function DecisionDue({ dueAt, now }: { dueAt: string | null; now: number }) {
  const { t, dateTime } = useI18n();
  if (!dueAt) return null;
  return (
    <>
      {Date.parse(dueAt) <= now ? <Tag tone="stop">{t('decision.overdue')}</Tag> : null}
      <time dateTime={dueAt}>{t('decision.due', { at: dateTime(dueAt, now) })}</time>
    </>
  );
}
