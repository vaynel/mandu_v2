import { useI18n } from './lib/i18n.js';
import { Brand } from './ui/Brand.js';
import { Button } from './ui/Button.js';
import { CenterPage } from './ui/Page.js';

/** 로그인 전 첫 화면. 로그인은 조직의 계정 서비스에서 하고 Mandu는 비밀번호를 받지 않는다.
    표시 언어는 설정에서 고른 값을 따르고, 고른 적이 없으면 브라우저 언어를 따른다. */
export function Login({ returnTo }: { returnTo: string }) {
  const { t } = useI18n();
  return (
    <CenterPage title={t('login.title')} lede={t('login.lede')} note={t('login.note')} brand={<Brand />}>
      <Button variant="primary" size="lg" href={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
        {t('login.button')}
      </Button>
    </CenterPage>
  );
}
