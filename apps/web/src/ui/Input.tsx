import { ChevronDown } from 'lucide-react';
import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cx } from './cx.js';

const controlClass = 'w-full rounded-md border-0 bg-surface text-base text-text shadow-line-strong outline-accent placeholder:text-text-3 focus-visible:outline-2 focus-visible:outline-offset-0 disabled:opacity-50 aria-invalid:outline-2 aria-invalid:outline-stop pointer-coarse:text-md';

type Clean<T> = Omit<T, 'className' | 'style'>;

/** 한 줄 입력. code는 코드나 식별자를 넣는 칸이다. */
export function Input({ code = false, ...rest }: { code?: boolean } & Clean<InputHTMLAttributes<HTMLInputElement>>) {
  return <input className={cx(controlClass, 'h-ctl-md px-3 pointer-coarse:h-touch', code && 'font-mono text-sm')} {...rest} />;
}

/** 여러 줄 입력. code는 줄과 칸을 맞춰 적는 자료를 넣는 칸이다. */
export function Textarea({ code = false, ...rest }: { code?: boolean } & Clean<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  return <textarea className={cx(controlClass, 'min-h-16 resize-y px-3 py-2 leading-normal', code ? 'font-mono text-sm' : 'font-sans')} rows={3} {...rest} />;
}

/** 여럿 가운데 하나 고르기. */
export function Select({ children, ...rest }: Clean<SelectHTMLAttributes<HTMLSelectElement>>) {
  return (
    <span className="relative block w-full">
      <select className={cx(controlClass, 'h-ctl-md cursor-pointer appearance-none pr-8 pl-3 pointer-coarse:h-touch')} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute inset-y-0 right-2 my-auto size-4 text-text-3" aria-hidden="true" />
    </span>
  );
}
