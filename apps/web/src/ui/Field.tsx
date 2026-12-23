import type { ReactNode } from 'react';

/** 입력 하나와 그 이름, 설명, 오류를 묶는다. htmlFor에는 입력의 id를 준다. 입력이 아닌 값이나 단추를 묶을 때는 htmlFor를 주지 않는다. */
export function Field({ label, htmlFor, required = false, hint, error, children }: { label: string; htmlFor?: string; required?: boolean; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const labelClass = 'text-sm leading-tight font-semibold text-text';
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      {htmlFor === undefined ? (
        <span className={labelClass}>{label}</span>
      ) : (
        <label className={labelClass} htmlFor={htmlFor}>
          {label}
          {required ? <span className="ml-1 text-xs font-medium text-turn">필수</span> : null}
        </label>
      )}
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
