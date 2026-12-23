import { LogOut } from 'lucide-react';
import { useId } from 'react';
import { PageHead, Panel, useToast } from './components.js';
import { api, type Me } from './lib/api.js';
import { type Lang, useI18n } from './lib/i18n.js';

/**
 * 내 계정 설정: 표시 언어, 계정 코드, 로그아웃.
 * 내 설정 화면과 프로젝트 설정의 내 계정 탭이 같은 내용을 쓴다.
 */
export function AccountSettings({ me }: { me: Me }) {
  const { t, lang, setLang, errorText } = useI18n();
  const toast = useToast();
  const langId = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(me.id);
      toast(t('account.code.copied'));
    } catch {
      toast(t('account.code.copyFailed'));
    }
  }

  async function logout() {
    try {
      // 로그인 서버의 세션까지 끝내야 같은 브라우저에서 다시 들어올 때 계정을 묻는다.
      window.location.assign(await api.logout());
    } catch (error) {
      toast(errorText(error));
    }
  }

  return (
    <>
      <Panel id="settings-display-title" title={t('settings.display')} form>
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
      </Panel>

      <Panel id="settings-account-title" title={t('settings.account')} form next>
        <div className="panel__body form">
          <div className="frow">
            <span className="frow__label">{t('settings.name')}</span>
            <div className="frow__ctl">
              <span className="frow__value">{me.displayName}</span>
              <small>{t('settings.name.hint')}</small>
            </div>
          </div>
          <div className="frow">
            <span className="frow__label">{t('account.code')}</span>
            <div className="frow__ctl">
              <span className="codeline">
                <code translate="no">{me.id}</code>
                <button className="btn" type="button" onClick={() => void copy()}>
                  {t('account.code.copy')}
                </button>
              </span>
              <small>{t('account.code.hint')}</small>
            </div>
          </div>
          <div className="frow">
            <span className="frow__label">{t('account.logout')}</span>
            <div className="frow__ctl">
              <button className="btn" type="button" onClick={() => void logout()}>
                <LogOut className="ic" aria-hidden="true" />
                {t('account.logout')}
              </button>
              <small>{t('settings.logout.hint')}</small>
            </div>
          </div>
        </div>
      </Panel>
    </>
  );
}

/** 내 설정. 참여한 프로젝트가 없어도 열 수 있다. */
export function Settings({ me }: { me: Me }) {
  const { t } = useI18n();
  return (
    <div className="page page--form">
      <PageHead title={t('account.settings')} />
      <AccountSettings me={me} />
    </div>
  );
}
