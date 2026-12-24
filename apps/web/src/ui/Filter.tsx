import { ChevronDown, Search, SlidersHorizontal } from 'lucide-react';
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, useId } from 'react';
import { Button } from './Button.js';
import { Count } from './Count.js';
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

/** 필터 줄 위나 옆에 두는 검색 입력. label은 화면 읽기 프로그램이 읽는 이름이다. */
export function FilterSearch({ label, ...rest }: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'style' | 'type' | 'aria-label'>) {
  return (
    <label className="flex h-ctl-sm w-full cursor-text items-center gap-1.5 rounded-md bg-surface px-2 text-text-3 shadow-line-strong focus-within:outline-2 focus-within:outline-accent pointer-coarse:h-touch">
      <Search className="size-4 flex-none" aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <input className="h-full min-w-0 flex-1 appearance-none border-0 bg-transparent text-sm text-text outline-none placeholder:text-text-3 pointer-coarse:text-md" type="search" {...rest} />
    </label>
  );
}

/** 필터 줄 안에서 같은 것을 거르는 단추들을 묶는다(상태). */
export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-none items-center gap-1 sm:flex-wrap" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** 거른 결과가 몇 건인지 알리는 글. 바뀌면 화면 읽기 프로그램에 알린다. */
export function FilterNote({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs whitespace-nowrap text-text-3" role="status">
      {children}
    </span>
  );
}

/** 필터를 한 줄로 늘어놓는다. 좁은 화면에서는 줄을 바꾸지 않고 옆으로 민다. label을 주면 그 이름의 묶음이 된다. */
export function FilterBar({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 overflow-x-auto p-1 pointer-coarse:py-2 sm:flex-wrap sm:overflow-visible" role={label === undefined ? undefined : 'group'} aria-label={label}>
      {children}
    </div>
  );
}

/**
 * 필터를 고르는 창을 여는 단추. 좁은 화면에서 필터 줄 대신 검색 옆에 하나만 둔다. count는 켜진 필터의 수이며 0이면 보이지 않는다.
 * name은 화면 읽기 프로그램이 읽는 이름이다("필터, 2개 켜짐"). 창이 떠 있는지는 aria-expanded로 알린다.
 */
export function FilterButton({ label, name, count, ...rest }: { label: string; name: string; count: number } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'aria-label' | 'aria-haspopup' | 'children'>) {
  return (
    <Button size="sm" aria-label={name} aria-haspopup="dialog" {...rest}>
      <SlidersHorizontal className="size-4 flex-none" aria-hidden="true" />
      {label}
      {count === 0 ? null : <Count value={count} on />}
    </Button>
  );
}

/** 필터 창 안의 한 묶음: 이름과 그 아래에 줄을 바꿔 가며 늘어놓은 고를 것들(FilterToggle). 누르는 영역이 겹치지 않게 줄 사이를 띄운다. */
export function FilterChoices({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-sm font-semibold text-text">
        {label}
      </span>
      <div className="flex flex-wrap gap-x-2 gap-y-4 py-2" role="group" aria-labelledby={id}>
        {children}
      </div>
    </div>
  );
}
