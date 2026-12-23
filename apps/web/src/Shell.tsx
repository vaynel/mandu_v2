import { LogOut, Settings as SettingsIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandMark, initial, useToast } from './components.js';
import { api, type Me } from './lib/api.js';
import { useI18n } from './lib/i18n.js';
import { onLinkClick } from './lib/router.js';

/** 로그인한 뒤의 공통 틀: 위쪽 줄에 제품 이름, 내 계정, 설정과 로그아웃. */
export function Shell({ me, wide = false, children }: { me: Me; wide?: boolean; children: ReactNode }) {
  const { t, errorText } = useI18n();
  const toast = useToast();

  async function logout() {
    try {
      // 로그인 서버의 세션까지 끝내야 같은 브라우저에서 다시 들어올 때 계정을 묻는다.
      window.location.assign(await api.logout());
    } catch (error) {
      toast(errorText(error));
    }
  }

  return (
    <main className="main">
      <div className="projects">
        <header className="projects__top">
          <a className="login__brand" href="/" onClick={onLinkClick}>
            <BrandMark />
            <span translate="no">Mandu</span>
          </a>
          <div className="projects__account">
            <span className="projects__name">{me.displayName}</span>
            <span className="av av--me" aria-hidden="true">
              {initial(me.displayName)}
            </span>
            <a className="btn btn--quiet" href="/settings" onClick={onLinkClick}>
              <SettingsIcon className="ic" aria-hidden="true" />
              {t('account.settings')}
            </a>
            <button className="btn btn--quiet" type="button" onClick={() => void logout()}>
              <LogOut className="ic" aria-hidden="true" />
              {t('account.logout')}
            </button>
          </div>
        </header>
        <div className={wide ? 'projects__body projects__body--wide' : 'projects__body'}>{children}</div>
      </div>
    </main>
  );
}
