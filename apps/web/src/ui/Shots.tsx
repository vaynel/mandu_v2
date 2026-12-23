import { X } from 'lucide-react';
import { type DragEvent, type ReactNode, useRef, useState } from 'react';
import { Button } from './Button.js';
import { cx, focusClass } from './cx.js';
import { Dialog } from './Dialog.js';

export interface Shot {
  id: string;
  src: string;
  name: string;
  /** 이름 아래의 짧은 설명(올린 사람과 날짜). */
  meta: string;
  openLabel: string;
  /** 주면 그림 위에 떼는 단추가 생긴다. */
  removeLabel?: string | undefined;
}

/** 그림 목록. 작은 그림을 누르면 onOpen을 부른다. 좁은 화면에서는 두 장씩 놓는다. */
export function Shots({ shots, busy = false, onOpen, onRemove }: { shots: Shot[]; busy?: boolean; onOpen(id: string): void; onRemove(id: string): void }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {shots.map((shot) => (
        <li key={shot.id} className="relative flex min-w-0 flex-col">
          <button className={cx('block aspect-4/3 w-full cursor-zoom-in overflow-hidden rounded-md bg-sunken shadow-line hover:shadow-line-strong', focusClass)} type="button" aria-label={shot.openLabel} onClick={() => onOpen(shot.id)}>
            <img className="block size-full object-cover object-top" src={shot.src} alt="" loading="lazy" data-testid="shot-thumb" />
          </button>
          <p className="mt-1.5 truncate text-sm font-medium text-text" title={shot.name}>
            {shot.name}
          </p>
          <p className="truncate text-xs text-text-3">{shot.meta}</p>
          {shot.removeLabel === undefined ? null : (
            <button
              className={cx('absolute top-1 right-1 grid size-ctl-sm cursor-pointer place-items-center rounded-full border border-on-inverse bg-inverse text-on-inverse hover:bg-stop disabled:cursor-default disabled:opacity-50 pointer-coarse:after:absolute pointer-coarse:after:-inset-3', focusClass)}
              type="button"
              disabled={busy}
              aria-label={shot.removeLabel}
              onClick={() => onRemove(shot.id)}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 그림 파일을 고르는 단추. 고른 파일은 onPick으로 넘긴다. 같은 파일을 다시 골라도 넘어온다. */
export function ShotAdd({ label, accept, disabled = false, icon, onPick }: { label: string; accept: string; disabled?: boolean; icon?: ReactNode; onPick(files: File[]): void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button size="xs" disabled={disabled} onClick={() => input.current?.click()}>
        {icon}
        {label}
      </Button>
      <input
        ref={input}
        className="sr-only"
        type="file"
        tabIndex={-1}
        aria-label={label}
        accept={accept}
        multiple
        disabled={disabled}
        onChange={(event) => {
          onPick([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
    </>
  );
}

/**
 * 그림을 끌어다 놓거나 붙여 넣는 자리. 파일을 끌고 들어오면 테두리로 알린다.
 * enabled가 꺼져 있으면 받지 않는다. 받은 파일은 onFiles로 넘긴다. 붙여 넣기는 그림만 받는다.
 */
export function ShotDrop({ enabled, onFiles, children }: { enabled: boolean; onFiles(files: File[]): void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cx('rounded-lg', over && 'bg-sunken outline-2 outline-offset-4 outline-accent')}
      onPaste={(event) => {
        if (!enabled) return;
        const images = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
        if (images.length === 0) return;
        event.preventDefault();
        onFiles(images);
      }}
      onDragOver={(event: DragEvent) => {
        if (!enabled || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event: DragEvent) => {
        if (!enabled) return;
        event.preventDefault();
        setOver(false);
        onFiles([...event.dataTransfer.files]);
      }}
    >
      {children}
    </div>
  );
}

/** 그림 한 장을 크게 본다. shot이 null이면 닫혀 있다. Esc나 그림 바깥을 누르면 닫힌다. */
export function ShotView({ shot, original, close, onClose }: { shot: { src: string; name: string } | null; original: string; close: string; onClose(): void }) {
  if (shot === null) return null;
  return (
    <Dialog open wide dismiss title={shot.name} onClose={onClose}>
      {/* 그림이 길어도 닫는 단추가 먼저 보이게 그림 위에 둔다. */}
      <div className="flex flex-wrap justify-end gap-2">
        <Button href={shot.src} target="_blank" rel="noopener noreferrer">
          {original}
        </Button>
        <Button autoFocus onClick={onClose}>
          {close}
        </Button>
      </div>
      <img className="mx-auto block h-auto max-w-full rounded-md shadow-line" src={shot.src} alt={shot.name} />
    </Dialog>
  );
}
