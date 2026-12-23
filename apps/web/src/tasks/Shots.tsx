import { ImagePlus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { TaskDetail, TaskFile } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';

export const SHOT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024;
const src = (file: TaskFile) => `/api/v1/files/${encodeURIComponent(file.id)}`;

/**
 * 작업 결과에 붙이는 화면 그림. 리뷰하는 사람이 글만이 아니라 실제 화면을 업무 안에서 본다.
 * 고르거나, 끌어다 놓거나, 화면을 찍어 바로 붙여 넣어 올린다. 누르면 크게 본다.
 */
export function Shots({
  task,
  busy,
  onAdd,
  onRemove,
  onReject,
}: {
  task: TaskDetail;
  busy: boolean;
  onAdd(files: File[]): void;
  onRemove(file: TaskFile): void;
  onReject(reason: 'type' | 'size'): void;
}) {
  const { t, date } = useI18n();
  const inputId = useId();
  const [open, setOpen] = useState<TaskFile | null>(null);
  const [over, setOver] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open !== null && dialog.current !== null && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  /** 받을 수 있는 그림만 골라 넘기고, 받을 수 없는 것은 이유를 알린다. */
  function take(list: Iterable<File>) {
    const files = [...list];
    if (files.length === 0) return;
    if (files.some((file) => !SHOT_TYPES.includes(file.type))) onReject('type');
    else if (files.some((file) => file.size > MAX_BYTES)) onReject('size');
    const accepted = files.filter((file) => SHOT_TYPES.includes(file.type) && file.size <= MAX_BYTES);
    if (accepted.length > 0) onAdd(accepted);
  }

  if (task.files.length === 0 && !task.canAttach) return null;
  return (
    <section
      className={over ? 'shots is-over' : 'shots'}
      aria-labelledby={`${inputId}-title`}
      // 화면을 찍어 클립보드에 둔 그림을 이 칸에서 바로 붙여 넣는다.
      onPaste={(event) => {
        if (!task.canAttach) return;
        const images = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
        if (images.length === 0) return;
        event.preventDefault();
        take(images);
      }}
      onDragOver={(event) => {
        if (!task.canAttach || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        if (!task.canAttach) return;
        event.preventDefault();
        setOver(false);
        take(event.dataTransfer.files);
      }}
    >
      <header className="shots__head">
        <h4 id={`${inputId}-title`}>{t('shots.title')}</h4>
        {task.files.length === 0 ? null : <span className="count">{task.files.length}</span>}
        {task.canAttach ? (
          <>
            <label className="btn btn--xs shots__add" htmlFor={inputId} aria-disabled={busy}>
              <ImagePlus className="ic" aria-hidden="true" />
              {t('shots.add')}
            </label>
            <input
              id={inputId}
              className="sr"
              type="file"
              accept={SHOT_TYPES.join(',')}
              multiple
              disabled={busy}
              onChange={(event) => {
                take(event.target.files ?? []);
                // 같은 파일을 다시 골라도 올릴 수 있게 비운다.
                event.target.value = '';
              }}
            />
          </>
        ) : null}
      </header>
      {task.files.length === 0 ? (
        <p className="shots__empty">{t('shots.empty')}</p>
      ) : (
        <ul className="shots__list">
          {task.files.map((file) => (
            <li key={file.id}>
              <button className="shots__thumb" type="button" onClick={() => setOpen(file)} aria-label={t('shots.open', { name: file.name })}>
                <img src={src(file)} alt="" loading="lazy" />
              </button>
              <p className="shots__name" title={file.name}>
                {file.name}
              </p>
              <p className="shots__meta">
                {file.uploadedBy ?? ''} {date(file.createdAt)}
              </p>
              {file.canRemove ? (
                <button className="shots__remove" type="button" disabled={busy} onClick={() => onRemove(file)} aria-label={t('shots.remove', { name: file.name })}>
                  <X className="ic" aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {task.canAttach ? <p className="shots__hint">{t('shots.hint')}</p> : null}
      {open === null ? null : (
        <dialog
          ref={dialog}
          className="dialog shots__view"
          aria-label={open.name}
          onClose={() => setOpen(null)}
          // 그림 바깥을 누르면 닫는다.
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(null);
          }}
        >
          <div className="shots__viewhead">
            <strong>{open.name}</strong>
            <a className="btn btn--xs" href={src(open)} target="_blank" rel="noopener noreferrer">
              {t('shots.original')}
            </a>
            <button className="btn btn--xs" type="button" onClick={() => setOpen(null)}>
              {t('shots.close')}
            </button>
          </div>
          <img src={src(open)} alt={open.name} />
        </dialog>
      )}
    </section>
  );
}
