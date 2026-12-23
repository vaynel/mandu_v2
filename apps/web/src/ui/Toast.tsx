import { cx } from './cx.js';

/** 방금 한 일의 결과를 화면 아래에 잠깐 알린다. message가 null이면 보이지 않는다. 띄우고 지우는 것은 부르는 쪽이 한다. */
export function Toast({ message }: { message: string | null }) {
  return (
    <div className={cx('pointer-events-none fixed inset-x-4 bottom-6 z-50 flex justify-center transition-opacity duration-200 ease-out', message === null ? 'opacity-0' : 'opacity-100')} role="status" aria-live="polite">
      {message === null ? null : <p className="max-w-dialog rounded-lg bg-inverse px-4 py-2 text-sm text-on-inverse shadow-float">{message}</p>}
    </div>
  );
}
