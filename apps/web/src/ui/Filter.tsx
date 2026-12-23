import { ChevronDown } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { cx, focusClass, touchAreaClass } from './cx.js';

const chipClass = 'inline-flex h-ctl-sm flex-none items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap shadow-line-strong transition-colors duration-150 ease-out';
const offClass = 'bg-surface text-text-2 hover:text-text';
const onClass = 'bg-inverse text-on-inverse shadow-none';

/** 필터 줄에서 켜고 끄는 것. 여러 개를 함께 켤 수 있다. 켜진 것은 색을 뒤집어 보여 준다. */
export function FilterToggle({ pressed, children, ...rest }: { pressed: boolean; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'aria-pressed'>) {
  return (
    <button className={cx(chipClass, 'cursor-pointer', pressed ? onClass : offClass, touchAreaClass, focusClass)} type="button" aria-pressed={pressed} {...rest}>
      {children}
    </button>
  );
}

/**
 * 필터 줄에서 여럿 가운데 하나를 고르는 것. shown은 지금 고른 것의 이름이다.
 * 기본값이 아닌 것을 고르면(active) 켜진 모양이 된다. 고르는 창은 기기의 것을 쓴다.
 */
export function FilterSelect({ label, shown, active, children, ...rest }: { label: string; shown: string; active: boolean; children: ReactNode } & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className' | 'style' | 'aria-label'>) {
  return (
    <span className={cx(chipClass, 'relative focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent', active ? onClass : offClass)}>
      <span className={cx(!active && 'text-text-3')}>{label}</span>
      <span className="font-medium">{shown}</span>
      <ChevronDown className="size-3 flex-none" aria-hidden="true" />
      <select className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 pointer-coarse:-inset-y-2 pointer-coarse:h-touch" aria-label={label} {...rest}>
        {children}
      </select>
    </span>
  );
}

/** 필터를 한 줄로 늘어놓는다. 좁은 화면에서는 줄을 바꾸지 않고 옆으로 민다. */
export function FilterBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 overflow-x-auto p-1 pointer-coarse:py-2 sm:flex-wrap sm:overflow-visible" role="group" aria-label={label}>
      {children}
    </div>
  );
}
