import { useEffect, useRef, useState } from 'react';

/** 탭을 다시 볼 때, 마지막으로 읽은 지 이만큼 지나지 않았으면 다시 읽지 않는다. 탭을 빠르게 오갈 때 연달아 부르지 않게 한다. */
const RETURN_GAP_MS = 2000;
const MINUTE_MS = 60_000;

/**
 * 가려 둔 탭이 다시 보이면 부른다. 켜 둔 화면이 낡지 않게 한다.
 * everyMs를 주면 탭이 보이는 동안 그 간격으로도 부른다. 가려 둔 탭에서는 부르지 않는다.
 */
export function useRevisit(onReturn: () => void, everyMs?: number): void {
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    let hidden = document.visibilityState === 'hidden';
    let last = Date.now();
    const run = () => {
      last = Date.now();
      latest.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hidden = true;
        return;
      }
      if (!hidden || Date.now() - last < RETURN_GAP_MS) return;
      hidden = false;
      run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const timer = everyMs === undefined ? undefined : window.setInterval(() => (document.visibilityState === 'hidden' ? undefined : run()), everyMs);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [everyMs]);
}

/**
 * 서버의 시계로 본 지금(ms). 보이는 동안 1분마다 다시 그려 지난 시간과 확인 필요를 새로 계산하게 한다. 서버에 묻지 않는다.
 * serverNow는 자료를 읽을 때 서버가 알려 준 시각이다. 보는 쪽의 시계가 어긋나 있어도 그 차이만큼 맞춘다.
 */
export function useServerClock(serverNow: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const current = Date.now();
    setNow(current);
    setOffset(serverNow === null ? 0 : new Date(serverNow).getTime() - current);
  }, [serverNow]);
  useRevisit(() => setNow(Date.now()), MINUTE_MS);
  return now + offset;
}
