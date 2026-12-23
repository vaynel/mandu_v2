import type { ReactNode } from 'react';
import { cx } from './cx.js';

/**
 * 화면의 내용을 담는 틀. 폭과 바깥 여백, 묶음 사이의 간격을 정한다. form은 입력 위주의 좁은 화면이다.
 * stack을 끄면 묶음 사이의 간격을 두지 않는다. 간격을 스스로 정하는 옛 화면을 담을 때만 끈다.
 */
export function Page({ form = false, stack = true, children }: { form?: boolean; stack?: boolean; children: ReactNode }) {
  return <div className={cx(stack && 'flex flex-col gap-4', 'px-4 pt-4 pb-10 sm:px-6 sm:pt-6 sm:pb-12 lg:px-8', form ? 'max-w-form' : 'max-w-page')}>{children}</div>;
}

/** 앱 틀 없이 가운데에 하나만 두는 화면(로그인): 로고, 큰 제목, 설명, 동작(children), 작은 안내. */
export function CenterPage({ embedded = false, brand, title, lede, note, children }: { /** 견본처럼 다른 상자 안에 그릴 때. 화면 높이를 채우지 않는다. */ embedded?: boolean; brand: ReactNode; title: string; lede: string; note?: string; children: ReactNode }) {
  return (
    <main className={cx('flex flex-col justify-center bg-bg px-6 py-10 font-sans text-base leading-normal text-text', !embedded && 'min-h-dvh')}>
      <div className="mx-auto flex w-full max-w-dialog flex-col items-start gap-4">
        {brand}
        <h1 className="mt-4 text-2xl leading-tight font-semibold text-balance sm:text-display">{title}</h1>
        <p className="text-md text-text-2">{lede}</p>
        <div className="mt-4">{children}</div>
        {note === undefined ? null : <p className="text-sm text-text-3">{note}</p>}
      </div>
    </main>
  );
}
