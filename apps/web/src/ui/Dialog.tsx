import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from './cx.js';

/**
 * 화면 위에 뜨는 창. open이 true인 동안 떠 있고, Esc나 바깥의 닫기 동작은 onClose로 알린다.
 * actions에는 단추를 오른쪽 끝에 주 동작이 오도록 둔다. wide는 그림처럼 큰 내용을 볼 때 쓴다.
 * dismiss를 주면 창 바깥을 눌러도 닫힌다. 입력이 없고 보기만 하는 창에 쓴다.
 * 닫히거나 화면에서 빠지면 창을 연 요소로 포커스를 돌려준다. 그 요소가 사라졌으면 화면의 내용(main)으로 보낸다.
 * 본문은 창의 설명으로 읽힌다. 그림을 보는 wide 창은 제목만 읽는다.
 */
export function Dialog({ open, title, wide = false, dismiss = false, actions, onClose, children }: { open: boolean; title: string; wide?: boolean; dismiss?: boolean; actions?: ReactNode; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || !open) return;
    // 창 안의 autoFocus 단추는 창이 뜨기 전에는 포커스를 받지 못하므로, 이때의 포커스가 창을 연 요소다.
    const opener = document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement) ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener !== null && opener.isConnected && opener !== document.body) opener.focus();
      else document.querySelector<HTMLElement>('main')?.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={cx('m-auto w-full overscroll-contain rounded-xl border-0 bg-surface p-5 text-text shadow-float backdrop:bg-inverse/40', wide ? 'max-h-tall max-w-viewer' : 'max-w-dialog')}
      aria-labelledby={titleId}
      aria-describedby={wide ? undefined : bodyId}
      onClick={(event) => {
        if (dismiss && event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId} className="text-md leading-snug font-semibold wrap-anywhere">
        {title}
      </h2>
      <div id={bodyId} className="mt-2 flex flex-col gap-4 text-base text-text-2">
        {children}
      </div>
      {actions === undefined ? null : <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>}
    </dialog>
  );
}
