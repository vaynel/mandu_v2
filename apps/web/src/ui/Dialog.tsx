import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from './cx.js';

/**
 * 화면 위에 뜨는 창. open이 true인 동안 떠 있고, Esc나 바깥의 닫기 동작은 onClose로 알린다.
 * actions에는 단추를 오른쪽 끝에 주 동작이 오도록 둔다. wide는 그림처럼 큰 내용을 볼 때 쓴다.
 * dismiss를 주면 창 바깥을 눌러도 닫힌다. 입력이 없고 보기만 하는 창에 쓴다.
 */
export function Dialog({ open, title, wide = false, dismiss = false, actions, onClose, children }: { open: boolean; title: string; wide?: boolean; dismiss?: boolean; actions?: ReactNode; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={cx('m-auto w-full rounded-xl border-0 bg-surface p-5 text-text shadow-float backdrop:bg-inverse/40', wide ? 'max-w-page' : 'max-w-dialog')}
      aria-labelledby={titleId}
      onClick={(event) => {
        if (dismiss && event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId} className="text-md leading-snug font-semibold">
        {title}
      </h2>
      <div className="mt-2 flex flex-col gap-4 text-base text-text-2">{children}</div>
      {actions === undefined ? null : <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>}
    </dialog>
  );
}
