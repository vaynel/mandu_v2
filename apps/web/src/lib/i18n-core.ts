import { en, ko, type MessageKey } from './messages.js';

export type Lang = 'ko' | 'en';
export type Vars = Record<string, string | number>;

export const catalogs: Record<Lang, Record<MessageKey, string>> = { ko, en };

/** 기준 시각을 주면 보는 사람의 시간대에서 해가 다른 날짜에 연도도 표시한다. */
export function dateTimeFormatter(lang: Lang) {
  const locale = lang === 'ko' ? 'ko-KR' : 'en-US';
  const options = { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;
  const short = new Intl.DateTimeFormat(locale, options);
  const full = new Intl.DateTimeFormat(locale, { ...options, year: 'numeric' });
  return (iso: string, now?: number) => {
    const date = new Date(iso);
    const showYear = now !== undefined && date.getFullYear() !== new Date(now).getFullYear();
    return (showYear ? full : short).format(date);
  };
}

/**
 * 앞말의 받침에 맞는 조사를 붙인다. forms는 "이/가", "을/를", "으로/로"처럼 받침 있는 쪽을 먼저 쓴다.
 * 한글로 끝나지 않는 말에는 두 형태를 함께 적는다.
 */
export function particle(word: string, forms: string): string {
  const [closed = '', open = ''] = forms.split('/');
  const code = word.charCodeAt(word.length - 1);
  if (Number.isNaN(code) || code < 0xac00 || code > 0xd7a3) {
    return closed.endsWith(open) ? `${word}(${closed.slice(0, closed.length - open.length)})${open}` : `${word}${closed}(${open})`;
  }
  const final = (code - 0xac00) % 28;
  // "으로/로"는 ㄹ 받침 뒤에도 "로"를 쓴다.
  const useOpen = final === 0 || (closed === '으로' && final === 8);
  return `${word}${useOpen ? open : closed}`;
}

/** 문구의 {이름} 자리에 값을 넣는다. {이름:이/가}처럼 쓰면 값 뒤에 맞는 조사를 붙인다. */
export function format(lang: Lang, key: MessageKey, vars: Vars = {}): string {
  return catalogs[lang][key].replace(/\{(\w+)(?::([^}]+))?\}/g, (whole, name: string, forms: string | undefined) => {
    if (!(name in vars)) return whole;
    const value = String(vars[name]);
    return forms === undefined ? value : particle(value, forms);
  });
}

/** 처음 들어온 사람은 브라우저 언어를 따르고, 고른 적이 있으면 그 값을 쓴다. */
export function initialLang(stored: string | null, browser: readonly string[]): Lang {
  if (stored === 'ko' || stored === 'en') return stored;
  if (browser.length === 0) return 'ko';
  return browser.some((tag) => tag.toLowerCase().startsWith('ko')) ? 'ko' : 'en';
}
