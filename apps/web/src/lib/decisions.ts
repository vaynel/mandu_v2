import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';

/* 위쪽 줄에 보이는 "내가 처리할 것"의 개수. 주기적으로 묻지 않고, 화면을 옮길 때와 결정을 처리한 뒤에만 다시 읽는다. */

const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 리뷰를 통과시키거나 수정 요청을 처리해 개수가 달라졌을 수 있음을 알린다. */
export function decisionsChanged(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** 내가 처리할 것의 개수. 읽지 못했으면 앞서 읽은 값을 그대로 둔다. at은 지금 화면의 주소다. */
export function useDecisionCount(at: string): number {
  const changed = useSyncExternalStore(subscribe, () => version);
  const [count, setCount] = useState(0);
  useEffect(() => {
    let current = true;
    api.decisionCount().then(
      (next) => {
        if (current) setCount(next);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [at, changed]);
  return count;
}
