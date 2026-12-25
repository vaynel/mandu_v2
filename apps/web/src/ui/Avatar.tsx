import { cx } from './cx.js';
import { Tag } from './Tag.js';

/** 이름의 첫 글자. 이름이 비어 있으면 물음표를 쓴다. */
export function initial(name: string): string {
  const first = [...name.trim()][0];
  return first === undefined ? '?' : first.toUpperCase();
}

const SIZE_CLASS = { sm: 'size-5 text-2xs', md: 'size-ctl-sm text-xs' } as const;

/** 사람은 원, AI 팀원은 둥근 사각형. 색으로 구분하지 않는다. name이 null이면 정해지지 않았다는 빈 자리다. me는 위쪽 줄에서 나를 나타낼 때만 쓴다. */
export function Avatar({ name, kind = 'person', size = 'sm', me = false }: { name: string | null; kind?: 'person' | 'ai'; size?: keyof typeof SIZE_CLASS; me?: boolean }) {
  const shapeClass = kind === 'ai' ? 'rounded-sm' : 'rounded-full';
  if (name === null) return <span className={cx('inline-block flex-none border border-dashed border-mark', SIZE_CLASS[size], shapeClass)} aria-hidden="true" />;
  return (
    <span className={cx('inline-grid flex-none place-items-center leading-tight font-semibold', SIZE_CLASS[size], shapeClass, me ? 'bg-inverse text-on-inverse' : kind === 'ai' ? 'bg-surface text-text-2 shadow-line-strong' : 'bg-sunken text-text-2')} aria-hidden="true">
      {initial(name)}
    </span>
  );
}

/** 이름 옆에 붙이는 AI 팀원 표시. 모양(둥근 사각형)을 보지 못해도 글로 알 수 있게 한다. */
export function AiMark() {
  return <Tag tone="line">AI</Tag>;
}

/** 아바타와 이름. 이름이 길면 줄인다. AI 팀원이면 이름 뒤에 AI 표시를 붙인다. */
export function Who({ name, kind = 'person', none }: { name: string | null; kind?: 'person' | 'ai'; none: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm">
      <Avatar name={name} kind={kind} />
      <span className={cx('truncate', name === null ? 'text-text-3' : 'text-text')}>{name ?? none}</span>
      {kind === 'ai' && name !== null ? <AiMark /> : null}
    </span>
  );
}
