import { X } from 'lucide-react';
import { type ReactNode, useId, useRef } from 'react';
import { cx } from './cx.js';
import { IconButton } from './IconButton.js';
import { useModal } from './modal.js';

/**
 * 아래에서 올라오는 창. 좁은 화면에서 엄지가 닿는 아래쪽에 고를 것과 단추를 둔다. 대화상자와 같은 바탕과 그림자를 쓰고 위쪽 모서리만 둥글다.
 * Esc, 닫기 단추(close는 그 이름), 창 바깥을 누르면 onClose를 부른다. 떠 있는 동안 포커스는 창 안에 갇히고, 닫히면 연 요소로 돌아간다.
 * 내용이 길면 창 안에서 민다. footer는 선 아래에 늘 보이는 단추들이고, spread를 주면 마지막 단추가 남는 폭을 채운다.
 * status는 눈에 보이지 않고 화면 읽기 프로그램에만 알리는 글이다(고를 때마다 바뀌는 결과의 수).
 */
export function Sheet({ open, title, close, status, footer, spread = false, onClose, children }: { open: boolean; title: string; close: string; status?: string; footer?: ReactNode; spread?: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useModal(ref, open);

  return (
    <dialog
      ref={ref}
      className="mx-0 mt-auto mb-0 max-h-tall w-full max-w-full overflow-hidden overscroll-contain rounded-t-xl border-0 bg-surface p-0 text-text shadow-float transition-transform duration-200 ease-out backdrop:bg-inverse/40 starting:open:translate-y-full"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="flex max-h-tall flex-col pb-safe">
        <header className="flex flex-none items-center gap-2 border-b border-line py-1 pr-2 pl-4">
          <h2 id={titleId} className="min-w-0 flex-1 text-md leading-snug font-semibold wrap-anywhere">
            {title}
          </h2>
          <IconButton label={close} onClick={onClose}>
            <X className="size-4" aria-hidden="true" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
        {footer === undefined || footer === null ? null : <footer className={cx('flex flex-none flex-wrap items-center gap-2 border-t border-line p-4', spread && '*:last:flex-1')}>{footer}</footer>}
        {status === undefined ? null : (
          <p className="sr-only" role="status">
            {status}
          </p>
        )}
      </div>
    </dialog>
  );
}
