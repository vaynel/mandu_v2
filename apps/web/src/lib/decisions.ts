import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';

/* 위쪽 줄에 보이는 "내가 처리할 것"의 개수. 주기적으로 묻지 않는다.
   화면을 옮길 때, 결정을 처리하거나 프로젝트의 보관과 구성원을 바꾼 뒤, 그리고 가려 둔 탭을 다시 볼 때만 다시 읽는다. */

/** 탭을 다시 볼 때, 마지막으로 읽은 지 이만큼 지나지 않았으면 다시 읽지 않는다. 탭을 빠르게 오갈 때 연달아 부르지 않게 한다. */
const RETURN_GAP_MS = 2000;

const listeners = new Set<() => void>();
let version = 0;
/** 개수를 마지막으로 읽기 시작한 시각. */
let lastRead = 0;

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
    // 다른 탭이나 다른 사람이 처리했을 수 있으므로, 가려 둔 탭이 다시 보이면 한 번 다시 읽는다.
    let hidden = document.visibilityState === 'hidden';
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hidden = true;
        return;
      }
      if (!hidden || Date.now() - lastRead < RETURN_GAP_MS) return;
      hidden = false;
      decisionsChanged();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    let current = true;
    lastRead = Date.now();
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
