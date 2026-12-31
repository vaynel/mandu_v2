import { ApiError } from './api.js';
import { useCallback, useEffect, useRef, useState } from 'react';

export type Loaded<T> = { state: 'loading' } | { state: 'error'; error: unknown } | { state: 'ready'; data: T };

/** 화면에 필요한 자료를 불러온다. reload를 부르면 지금 보이는 내용을 유지한 채 다시 읽는다. */
export function useLoad<T>(load: () => Promise<T>, key: string): { result: Loaded<T>; reload(): Promise<void> } {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const latest = useRef(load);
  latest.current = load;
  const generation = useRef(0);

  const run = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    try {
      const data = await latest.current();
      if (mine === generation.current) setResult({ state: 'ready', data });
    } catch (error) {
      if (mine === generation.current) setResult({ state: 'error', error });
    }
  }, []);

  useEffect(() => {
    setResult({ state: 'loading' });
    void run();
    // key가 바뀌면 다른 대상을 보는 것이므로 처음부터 다시 읽는다.
  }, [key, run]);

  return { result, reload: run };
}

/**
 * useLoad와 같지만, 통신 실패 때만 앞서 읽은 자료를 유지한다. 권한 거절 때는 비운다. 적던 글이 있는 화면이 읽기 실패로 사라지지 않게 한다.
 * data가 null이면 아직 한 번도 읽지 못한 것이므로 result로 안내를 보인다. keep은 저장한 뒤 서버가 돌려준 자료를 바로 보이게 한다.
 */
export function useKeptLoad<T>(load: () => Promise<T>, key: string): { data: T | null; result: Loaded<T>; reload(): Promise<void>; keep(data: T): void } {
  const { result, reload } = useLoad(load, key);
  const [kept, setKept] = useState<{ key: string; data: T } | null>(null);
  useEffect(() => {
    if (result.state === 'ready') setKept({ key, data: result.data });
    else if (result.state === 'error' && result.error instanceof ApiError && result.error.status === 403) setKept(null);
    // 대상이 바뀐 직후에는 result가 앞 대상의 것이므로, 새로 읽은 결과가 왔을 때만 담는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  const denied = result.state === 'error' && result.error instanceof ApiError && result.error.status === 403;
  const keep = useCallback((data: T) => setKept({ key, data }), [key]);
  return { data: !denied && kept !== null && kept.key === key ? kept.data : null, result, reload, keep };
}
