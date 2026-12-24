import { cx } from './cx.js';

/**
 * 방금 한 일의 결과를 잠깐 알린다. message가 null이면 보이지 않는다. 띄우고 지우는 것은 부르는 쪽이 한다.
 * 넓은 화면에서는 아래에, 좁은 화면에서는 위에 뜬다. 좁은 화면의 아래에는 동작 줄(ActionBar)이 붙어 있어 겹치기 때문이다.
 */
export function Toast({ message }: { message: string | null }) {
  return (
    <div className={cx('pointer-events-none fixed inset-x-4 top-16 z-50 flex sm:top-auto sm:bottom-6 justify-center transition-opacity duration-200 ease-out', message === null ? 'opacity-0' : 'opacity-100')} role="status" aria-live="polite">
      {message === null ? null : <p className="max-w-dialog rounded-lg bg-inverse px-4 py-2 text-sm text-on-inverse shadow-float">{message}</p>}
    </div>
  );
}
