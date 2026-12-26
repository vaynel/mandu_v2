import { LogOut } from 'lucide-react';
import { useId, useState } from 'react';
import { MyAgents } from './Agents.js';
import { CommonRules } from './documents/CommonRules.js';
import { useToast } from './feedback.js';
import { api, type Me } from './lib/api.js';
import { type Lang, useI18n } from './lib/i18n.js';
import { readTheme, saveTheme, type Theme } from './lib/theme.js';
import { useCopyCode } from './projects/Projects.js';
import { Button } from './ui/Button.js';
import { Code } from './ui/Code.js';
import { Field } from './ui/Field.js';
import { Select } from './ui/Input.js';
import { Page } from './ui/Page.js';
import { PageHead } from './ui/PageHead.js';
import { Panel } from './ui/Panel.js';

/**
 * 내 계정 설정: 표시 언어, 계정 코드, 로그아웃.
 * 내 설정 화면과 프로젝트 설정의 내 계정 탭이 같은 내용을 쓴다.
 */
export function AccountSettings({ me }: { me: Me }) {
  const { t, lang, setLang, errorText } = useI18n();
  const toast = useToast();
  const langId = useId();
  const themeId = useId();
  const [theme, setTheme] = useState<Theme>(readTheme);
  const copy = useCopyCode(me);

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
      <Panel id="settings-display-title" title={t('settings.display')}>
        <div className="flex flex-col gap-5">
          <Field label={t('settings.lang')} htmlFor={langId} hint={t('settings.lang.hint')}>
            <Select id={langId} name="lang" value={lang} onChange={(event) => setLang(event.target.value as Lang)}>
              <option value="ko" lang="ko">
                한국어
              </option>
              <option value="en" lang="en">
                English
              </option>
            </Select>
          </Field>
          <Field label={t('settings.theme')} htmlFor={themeId} hint={t('settings.theme.hint')}>
            <Select
              id={themeId}
              name="theme"
              value={theme}
              onChange={(event) => {
                const next = event.target.value as Theme;
                setTheme(next);
                saveTheme(next);
              }}
            >
              <option value="system">{t('settings.theme.system')}</option>
              <option value="light">{t('settings.theme.light')}</option>
              <option value="dark">{t('settings.theme.dark')}</option>
            </Select>
          </Field>
        </div>
      </Panel>

      <Panel id="settings-account-title" title={t('settings.account')}>
        <div className="flex flex-col gap-5">
          <Field label={t('settings.name')} hint={t('settings.name.hint')}>
            <span>{me.displayName}</span>
          </Field>
          <Field label={t('account.code')} hint={t('account.code.hint')}>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Code>{me.id}</Code>
              <Button onClick={() => void copy()}>{t('account.code.copy')}</Button>
            </span>
          </Field>
          <Field label={t('account.logout')} hint={t('settings.logout.hint')}>
            <Button onClick={() => void logout()}>
              <LogOut className="size-4" aria-hidden="true" />
              {t('account.logout')}
            </Button>
          </Field>
        </div>
      </Panel>
    </>
  );
}

/** 내 설정. 참여한 프로젝트가 없어도 열 수 있다. */
export function Settings({ me }: { me: Me }) {
  const { t } = useI18n();
  return (
    <Page form>
      <PageHead title={t('account.settings')} />
      <AccountSettings me={me} />
      <CommonRules me={me} />
      {/* 내가 책임지는 AI 팀원이 있을 때만 보인다. 프로젝트 설정의 내 계정 탭에는 두지 않는다. */}
      <MyAgents me={me} />
    </Page>
  );
}
