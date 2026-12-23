import { useId } from 'react';
import { type Lang, useI18n } from './lib/i18n.js';

/** 표시 언어 고르기. 이 브라우저에 저장되고 화면 문구만 바꾼다. 내 설정과 프로젝트 설정의 일반 탭에서 함께 쓴다. */
export function LanguageField() {
  const { t, lang, setLang } = useI18n();
  const langId = useId();
  return (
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
  );
}

/** 내 설정. 참여한 프로젝트가 없어도 열 수 있다. */
export function Settings() {
  const { t } = useI18n();
  return (
    <>
      <div className="pagehead">
        <h1>{t('account.settings')}</h1>
      </div>
      <section className="panel formpanel" aria-labelledby="settings-display-title">
        <header className="panel__head">
          <h2 id="settings-display-title">{t('settings.display')}</h2>
        </header>
        <div className="panel__body form">
          <LanguageField />
        </div>
      </section>
    </>
  );
}
