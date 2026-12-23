import { type ReactNode, useId } from 'react';
import { FieldContext } from './fieldContext.js';

/**
 * 입력 하나와 그 이름, 설명, 오류를 묶는다. htmlFor에는 입력의 id를 준다. 입력이 아닌 값이나 단추를 묶을 때는 htmlFor를 주지 않는다.
 * 설명과 오류는 안의 입력(Input, Textarea, Select)에 aria-describedby로 이어진다. required에는 이름 옆에 적을 글("필수")을 준다.
 */
export function Field({ label, htmlFor, required, hint, error, children }: { label: string; htmlFor?: string; required?: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const labelClass = 'text-sm leading-tight font-semibold text-text';
  const id = useId();
  const hasHint = hint !== undefined && hint !== null;
  const hasError = error !== undefined && error !== null;
  const describedBy = [hasError ? `${id}-error` : null, hasHint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      {htmlFor === undefined ? (
        <span className={labelClass}>{label}</span>
      ) : (
        <label className={labelClass} htmlFor={htmlFor}>
          {label}
          {required === undefined ? null : <span className="ml-1 text-xs font-medium text-turn">{required}</span>}
        </label>
      )}
      <FieldContext.Provider value={describedBy === '' ? undefined : describedBy}>{children}</FieldContext.Provider>
      {hasHint ? (
        <p id={`${id}-hint`} className="text-xs text-text-3">
          {hint}
        </p>
      ) : null}
      {hasError ? (
        <p id={`${id}-error`} className="text-sm text-stop" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
