import { useI18n } from './lib/i18n.js';
import type { MessageKey } from './lib/messages.js';
import { EmptyNote } from './ui/Note.js';
import { Page } from './ui/Page.js';
import { PageHead } from './ui/PageHead.js';
import { Tag } from './ui/Tag.js';

/** 메뉴에는 있지만 아직 만들지 않은 화면. 무엇이 들어올 자리인지와 아직 없다는 사실을 그대로 알린다. */
export function Soon({ title, body }: { title: MessageKey; body: MessageKey }) {
  const { t } = useI18n();
  return (
    <Page form>
      <PageHead title={t(title)}>
        <Tag tone="line">{t('soon.tag')}</Tag>
      </PageHead>
      <EmptyNote>
        {t(body)} {t('soon.note')}
      </EmptyNote>
    </Page>
  );
}
