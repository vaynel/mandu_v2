import { useSyncExternalStore } from 'react';

/** 가장 좁은 구간을 벗어나는 폭. 값은 theme.css의 --breakpoint-sm과 같다. */
const WIDER = '(min-width: 760px)';

function subscribe(listener: () => void): () => void {
  const media = window.matchMedia(WIDER);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

/**
 * 가장 좁은 화면(sm 미만, 모바일)인지. 같은 화면이 폭에 따라 구성을 바꿀 때 쓴다.
 * 클래스만으로 자리를 옮길 수 있으면 `sm:`을 쓰고, 요소의 자리나 종류가 달라질 때만 이것으로 가른다.
 * 한 번에 한 구성만 그리므로 화면 읽기 프로그램에 같은 내용이 두 번 읽히지 않는다.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => !window.matchMedia(WIDER).matches);
}
