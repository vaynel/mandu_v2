import { PageHead } from './components.js';
import { useI18n } from './lib/i18n.js';
import type { MessageKey } from './lib/messages.js';

/** 메뉴에는 있지만 아직 만들지 않은 화면. 무엇이 들어올 자리인지와 아직 없다는 사실을 그대로 알린다. */
export function Soon({ title, body }: { title: MessageKey; body: MessageKey }) {
  const { t } = useI18n();
  return (
    <div className="page page--form">
      <PageHead title={t(title)}>
        <span className="tag tag--line">{t('soon.tag')}</span>
      </PageHead>
      <section className="panel">
        <div className="panel__body emptynote">
          <p>{t(body)}</p>
          <p>{t('soon.note')}</p>
        </div>
      </section>
    </div>
  );
}
