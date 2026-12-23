import type { AnchorHTMLAttributes } from 'react';
import { cx, focusClass } from './cx.js';

/** 로고 그림. 어두운 네모 안의 만두. 파비콘(public/favicon.svg)과 같은 그림이다. */
export function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <svg className={cx('flex-none text-inverse', size === 'lg' ? 'size-10' : 'size-6')} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" className="fill-current" />
      <path d="M5.5 19.5a10.5 10.5 0 0 1 21 0c0 2.2-4.7 3.9-10.5 3.9S5.5 21.7 5.5 19.5Z" className="fill-on-inverse" />
      <path d="M11.8 12.9l1 2.6M16 11.6v2.9M20.2 12.9l-1 2.6" fill="none" className="stroke-current" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** 로고와 제품 이름. href를 주면 첫 화면으로 가는 링크가 된다. 손가락 기기에서는 그림만 남아도 누르는 영역이 44px을 넘게 넓힌다. compact는 좁은 화면에서 이름을 감춘다. */
export function Brand({ compact = false, label, ...rest }: { compact?: boolean; label?: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'style' | 'aria-label'>) {
  const inner = (
    <>
      <BrandMark />
      <span className={cx('text-md font-semibold text-text', compact && 'hidden lg:inline')} translate="no">
        Mandu
      </span>
    </>
  );
  if (rest.href === undefined) return <p className="flex items-center gap-2">{inner}</p>;
  return (
    <a className={cx('relative flex items-center gap-2 rounded-md pointer-coarse:after:absolute pointer-coarse:after:-inset-3', focusClass)} aria-label={label} {...rest}>
      {inner}
    </a>
  );
}
