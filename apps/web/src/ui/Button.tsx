import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import { cx, focusClass, touchClass } from './cx.js';

export type ButtonVariant = 'default' | 'primary' | 'turn' | 'danger' | 'quiet' | 'quietDanger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const BASE_CLASS = 'inline-flex flex-none cursor-pointer items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-150 ease-out disabled:cursor-default disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50';

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  default: 'bg-surface text-text shadow-line-strong hover:bg-sunken',
  primary: 'bg-inverse text-on-inverse hover:opacity-90',
  turn: 'bg-turn text-on-inverse hover:opacity-90',
  danger: 'bg-stop text-on-inverse hover:opacity-90',
  quiet: 'text-text-2 hover:bg-sunken hover:text-text',
  quietDanger: 'text-stop hover:bg-stop-bg',
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  xs: 'h-ctl-xs px-2 text-xs',
  sm: 'h-ctl-sm px-2 text-sm',
  md: 'h-ctl-md px-3 text-sm',
  lg: 'h-ctl-lg px-4 text-base',
};

type Common = { variant?: ButtonVariant; size?: ButtonSize; children: ReactNode };
type AsButton = Common & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> & { href?: undefined };
type AsLink = Common & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'style'> & { href: string };

/**
 * 단추. 한 화면에 주 단추(primary)는 하나만 둔다. 사람의 확인이나 결정은 turn, 지우기는 danger를 쓴다.
 * quietDanger는 눈에 덜 띄어야 하는 나가기나 지우기다.
 * href를 주면 같은 모양의 링크가 된다.
 */
export function Button({ variant = 'default', size = 'md', children, ...rest }: AsButton | AsLink) {
  const className = cx(BASE_CLASS, VARIANT_CLASS[variant], SIZE_CLASS[size], touchClass, focusClass);
  if (rest.href !== undefined) {
    return (
      <a className={className} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <button className={className} type="button" {...rest}>
      {children}
    </button>
  );
}
