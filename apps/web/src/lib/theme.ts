/* 화면 밝기. 고른 적이 없으면 기기의 설정을 따른다. 고른 값은 이 브라우저에 남는다. */

export type Theme = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'mandu-theme';

/** 저장된 값을 읽는다. 저장소를 못 쓰거나 모르는 값이면 기기 따름이다. */
export function parseTheme(stored: string | null): Theme {
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

export function readTheme(): Theme {
  try {
    return parseTheme(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'system';
  }
}

/** 문서에 밝기를 적용한다. 기기 따름이면 표시를 지워 브라우저가 기기의 설정을 따르게 한다. */
export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function saveTheme(theme: Theme): void {
  applyTheme(theme);
  try {
    if (theme === 'system') window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // 저장하지 못해도 이번 화면에는 적용된다.
  }
}
