import { type RefObject, useEffect } from 'react';

/**
 * 화면 위에 뜨는 창(dialog)을 open에 맞춰 띄우고 닫는다. 떠 있는 동안 포커스는 창 안에 갇힌다.
 * 닫히거나 화면에서 빠지면 창을 연 요소로 포커스를 돌려준다. 그 요소가 사라졌으면 화면의 내용(main)으로 보낸다.
 */
export function useModal(ref: RefObject<HTMLDialogElement | null>, open: boolean): void {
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
  }, [ref, open]);
}
