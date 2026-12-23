import { BrandMark } from './components.js';
import { useI18n } from './lib/i18n.js';

/** 로그인 전 첫 화면. 로그인은 조직의 계정 서비스에서 하고 Mandu는 비밀번호를 받지 않는다.
    표시 언어는 설정에서 고른 값을 따르고, 고른 적이 없으면 브라우저 언어를 따른다. */
export function Login({ returnTo }: { returnTo: string }) {
  const { t } = useI18n();
  return (
    <>
      <main className="main">
        <div className="login login--single">
          <section className="login__main">
            <p className="login__brand">
              <BrandMark />
              <span translate="no">Mandu</span>
            </p>
            <h1>{t('login.title')}</h1>
            <p className="login__lede">{t('login.lede')}</p>
            <a className="btn btn--primary btn--xl" href={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
              {t('login.button')}
            </a>
            <p className="login__note">{t('login.note')}</p>
          </section>
        </div>
      </main>
    </>
  );
}
