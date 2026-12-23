import { useId } from 'react';
import { type Lang, useI18n } from './lib/i18n.js';

/** 개인 설정. 표시 언어는 이 브라우저에 저장되고 화면 문구만 바꾼다. */
export function Settings() {
  const { t, lang, setLang } = useI18n();
  const langId = useId();
  return (
    <>
      <div className="pagehead">
        <h1>{t('settings.title')}</h1>
      </div>
      <section className="panel formpanel" aria-labelledby="settings-display-title">
        <header className="panel__head">
          <h2 id="settings-display-title">{t('settings.display')}</h2>
        </header>
        <div className="panel__body form">
          <div className="frow">
            <label className="frow__label" htmlFor={langId}>
              {t('settings.lang')}
            </label>
            <div className="frow__ctl">
              <select id={langId} className="inp" name="lang" value={lang} onChange={(event) => setLang(event.target.value as Lang)}>
                <option value="ko" lang="ko">
                  한국어
                </option>
                <option value="en" lang="en">
                  English
                </option>
              </select>
              <small>{t('settings.lang.hint')}</small>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
