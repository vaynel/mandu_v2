import type { InputHTMLAttributes, ReactNode } from 'react';

/** 켜고 끄는 선택. 글자를 눌러도 켜진다. hint는 그 아래의 짧은 설명이다. */
export function Checkbox({ children, hint, ...rest }: { children: ReactNode; hint?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'style' | 'type'>) {
  return (
    <label className="inline-flex min-h-ctl-xs cursor-pointer items-start gap-2 text-base text-text pointer-coarse:min-h-touch pointer-coarse:items-center">
      <input className="mt-0.5 size-4 flex-none accent-accent outline-accent focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:mt-0" type="checkbox" {...rest} />
      <span className="flex flex-col">
        {children}
        {hint === undefined ? null : <span className="text-xs text-text-3">{hint}</span>}
      </span>
    </label>
  );
}
