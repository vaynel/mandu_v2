import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { useRevisit } from './revisit.js';

/* 위쪽 줄에 보이는 "내가 처리할 것"의 개수. 주기적으로 묻지 않는다.
   화면을 옮길 때, 결정을 처리하거나 프로젝트의 보관과 구성원을 바꾼 뒤, 그리고 가려 둔 탭을 다시 볼 때만 다시 읽는다. */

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
  // 다른 탭이나 다른 사람이 처리했을 수 있으므로, 가려 둔 탭이 다시 보이면 한 번 다시 읽는다.
  useRevisit(decisionsChanged);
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
