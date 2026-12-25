import { type ReactNode, useContext, createContext, useId } from 'react';
import { cx } from './cx.js';

interface Group {
  name: string;
  value: string | null;
  disabled: boolean;
  onChange(value: string): void;
}

const GroupContext = createContext<Group>({ name: '', value: null, disabled: false, onChange: () => {} });

/**
 * 설명을 읽고 하나를 고르는 묶음. value가 null이면 아무것도 고르지 않은 것이다. label은 화면 읽기 프로그램이 읽는 묶음의 이름이다.
 * 이름만 보고 고를 수 있는 것은 입력의 Select를 쓴다.
 */
export function Choices({ label, value, disabled = false, onChange, children }: { label: string; value: string | null; disabled?: boolean; onChange(value: string): void; children: ReactNode }) {
  const name = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      <GroupContext.Provider value={{ name, value, disabled, onChange }}>{children}</GroupContext.Provider>
    </fieldset>
  );
}

/**
 * 고를 것 하나: 이름과 그 옆의 표시(tag), 아래의 설명(children). 상자 어디를 눌러도 골라진다.
 * extra는 이것을 골랐을 때만 상자 안에 나오는 입력이다(직접 입력).
 */
export function Choice({ value, title, tag, extra, children }: { value: string; title: string; tag?: ReactNode; extra?: ReactNode; children?: ReactNode }) {
  const group = useContext(GroupContext);
  const checked = group.value === value;
  return (
    <div className={cx('rounded-lg border-2 bg-surface outline-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2', checked ? 'border-inverse' : 'border-line', group.disabled && 'opacity-50')}>
      <label className={cx('flex min-h-touch items-start gap-3 p-3', !group.disabled && 'cursor-pointer')}>
        <input className="mt-0.5 size-4 flex-none accent-inverse outline-none" type="radio" name={group.name} value={value} checked={checked} onChange={() => group.onChange(value)} />
        <span className="flex min-w-0 flex-1 flex-col gap-1 text-sm leading-normal text-text-2">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <strong className="min-w-0 text-base leading-snug font-semibold wrap-anywhere text-text">{title}</strong>
            {tag}
          </span>
          {children}
        </span>
      </label>
      {checked && extra !== undefined ? <div className="px-3 pb-3">{extra}</div> : null}
    </div>
  );
}
