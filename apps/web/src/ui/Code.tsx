import type { ReactNode } from 'react';

/** 그대로 옮겨 적어야 하는 값(계정 코드, 식별자). 번역하지 않고 줄이 넘치면 끊어 보인다. */
export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-sm break-all text-text" translate="no">
      {children}
    </code>
  );
}
