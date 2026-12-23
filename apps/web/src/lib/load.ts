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
