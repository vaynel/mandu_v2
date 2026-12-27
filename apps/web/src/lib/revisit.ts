import { useEffect, useRef } from 'react';

/** 탭을 다시 볼 때, 마지막으로 읽은 지 이만큼 지나지 않았으면 다시 읽지 않는다. 탭을 빠르게 오갈 때 연달아 부르지 않게 한다. */
const RETURN_GAP_MS = 2000;

/** 가려 둔 탭이 다시 보이면 부른다. 주기적으로 묻지 않고도 켜 둔 화면이 낡지 않게 한다. */
export function useRevisit(onReturn: () => void): void {
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    let hidden = document.visibilityState === 'hidden';
    let last = Date.now();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hidden = true;
        return;
      }
      if (!hidden || Date.now() - last < RETURN_GAP_MS) return;
      hidden = false;
      last = Date.now();
      latest.current();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
}
