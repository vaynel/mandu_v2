import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError } from './api.js';
import { catalogs, format, initialLang, type Lang, type Vars } from './i18n-core.js';
import type { MessageKey } from './messages.js';

export type { Lang };

const STORAGE_KEY = 'mandu-lang';

interface I18n {
  lang: Lang;
  setLang(lang: Lang): void;
  t(key: MessageKey, vars?: Vars): string;
  /** 날짜를 이 언어의 표기로. */
  date(iso: string): string;
  /** 날짜와 시각을 이 언어의 표기로. 누가 언제 했는지 적을 때 쓴다. */
  dateTime(iso: string): string;
  /** API 오류를 사람이 읽을 문구로. */
  errorText(error: unknown): string;
}

const Context = createContext<I18n | null>(null);

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => initialLang(readStored(), navigator.languages));

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 저장하지 못해도 이번 화면에서는 바뀐 언어를 쓴다.
    }
  }, []);

  const value = useMemo<I18n>(() => {
    const t = (key: MessageKey, vars?: Vars) => format(lang, key, vars);
    const dates = new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'long', day: 'numeric' });
    const times = new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return {
      lang,
      setLang,
      t,
      date: (iso) => dates.format(new Date(iso)),
      dateTime: (iso) => times.format(new Date(iso)),
      errorText: (error) => {
        const code = error instanceof ApiError ? error.code : 'unknown';
        // 서버가 거절 사유를 고정된 이름으로 알려 주면 그 문구를 쓴다.
        if (error instanceof ApiError && code === 'invalid_request') {
          const reason = `reason.${error.message}` as MessageKey;
          if (reason in catalogs[lang]) return t(reason);
        }
        const key = `error.${code}` as MessageKey;
        return key in catalogs[lang] ? t(key) : t('error.unknown');
      },
    };
  }, [lang, setLang]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (value === null) throw new Error('I18nProvider is missing');
  return value;
}
