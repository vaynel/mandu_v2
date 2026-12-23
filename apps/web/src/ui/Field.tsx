import type { ReactNode } from 'react';

/** 입력 하나와 그 이름, 설명, 오류를 묶는다. htmlFor에는 입력의 id를 준다. */
export function Field({ label, htmlFor, required = false, hint, error, children }: { label: string; htmlFor: string; required?: boolean; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="text-sm leading-tight font-semibold text-text" htmlFor={htmlFor}>
        {label}
        {required ? <span className="ml-1 text-xs font-medium text-turn">필수</span> : null}
      </label>
      {children}
      {hint === undefined ? null : <p className="text-xs text-text-3">{hint}</p>}
      {error === undefined || error === null ? null : (
        <p className="text-sm text-stop" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
