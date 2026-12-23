import { ChevronDown } from 'lucide-react';
import { type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes, useContext } from 'react';
import { cx } from './cx.js';
import { FieldContext } from './fieldContext.js';

const controlClass = 'w-full rounded-md border-0 bg-surface text-base text-text shadow-line-strong outline-accent placeholder:text-text-3 focus-visible:outline-2 focus-visible:outline-offset-0 disabled:opacity-50 aria-invalid:outline-2 aria-invalid:outline-stop pointer-coarse:text-md';

type Clean<T> = Omit<T, 'className' | 'style'>;

/* 입력 묶음(Field) 안에 있으면 그 설명과 오류를 aria-describedby로 잇는다. 직접 준 값이 있으면 그것을 쓴다. */

/** 한 줄 입력. code는 코드나 식별자를 넣는 칸이다. */
export function Input({ code = false, ...rest }: { code?: boolean } & Clean<InputHTMLAttributes<HTMLInputElement>>) {
  const describedBy = useContext(FieldContext);
  return <input className={cx(controlClass, 'h-ctl-md px-3 pointer-coarse:h-touch', code && 'font-mono text-sm')} aria-describedby={describedBy} {...rest} />;
}

/** 여러 줄 입력. code는 줄과 칸을 맞춰 적는 자료를 넣는 칸이다. */
export function Textarea({ code = false, ...rest }: { code?: boolean } & Clean<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  const describedBy = useContext(FieldContext);
  return <textarea className={cx(controlClass, 'min-h-16 resize-y px-3 py-2 leading-normal', code ? 'font-mono text-sm' : 'font-sans')} rows={3} aria-describedby={describedBy} {...rest} />;
}

/** 여럿 가운데 하나 고르기. 표의 칸처럼 줄어드는 자리에서도 고른 값이 보이도록 가장 좁은 폭(pick)을 지킨다. */
export function Select({ children, ...rest }: Clean<SelectHTMLAttributes<HTMLSelectElement>>) {
  const describedBy = useContext(FieldContext);
  return (
    <span className="relative block w-full min-w-pick">
      <select className={cx(controlClass, 'h-ctl-md cursor-pointer appearance-none pr-8 pl-3 pointer-coarse:h-touch')} aria-describedby={describedBy} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute inset-y-0 right-2 my-auto size-4 text-text-3" aria-hidden="true" />
    </span>
  );
}
