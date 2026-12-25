import { ImagePlus } from 'lucide-react';
import { useId, useState } from 'react';
import type { TaskDetail, TaskFile } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { usePersonName } from '../lib/people.js';
import { Count } from '../ui/Count.js';
import { Part } from '../ui/Part.js';
import { ShotAdd, ShotDrop, Shots as ShotList, ShotView } from '../ui/Shots.js';
import { Text } from '../ui/Text.js';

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
  const personName = usePersonName();
  const titleId = useId();
  const [open, setOpen] = useState<TaskFile | null>(null);
  const find = (id: string) => task.files.find((file) => file.id === id) ?? null;

  /** 받을 수 있는 그림만 골라 넘기고, 받을 수 없는 것은 이유를 알린다. */
  function take(files: File[]) {
    if (files.length === 0) return;
    if (files.some((file) => !SHOT_TYPES.includes(file.type))) onReject('type');
    else if (files.some((file) => file.size > MAX_BYTES)) onReject('size');
    const accepted = files.filter((file) => SHOT_TYPES.includes(file.type) && file.size <= MAX_BYTES);
    if (accepted.length > 0) onAdd(accepted);
  }

  if (task.files.length === 0 && !task.canAttach) return null;
  return (
    // 화면을 찍어 클립보드에 둔 그림을 이 칸에서 바로 붙여 넣는다.
    <ShotDrop enabled={task.canAttach} onFiles={take}>
      <Part
        id={titleId}
        title={t('shots.title')}
        count={task.files.length === 0 ? null : <Count value={task.files.length} />}
        action={task.canAttach ? <ShotAdd label={t('shots.add')} accept={SHOT_TYPES.join(',')} disabled={busy} icon={<ImagePlus className="size-4" aria-hidden="true" />} onPick={take} /> : null}
      >
        {task.files.length === 0 ? (
          <Text tone="faint" block>
            {t('shots.empty')}
          </Text>
        ) : (
          <ShotList
            busy={busy}
            shots={task.files.map((file) => ({
              id: file.id,
              src: src(file),
              name: file.name,
              meta: `${file.uploadedBy === null ? '' : personName(file.uploadedBy, file.uploadedByKind)} ${date(file.createdAt)}`,
              openLabel: t('shots.open', { name: file.name }),
              removeLabel: file.canRemove ? t('shots.remove', { name: file.name }) : undefined,
            }))}
            onOpen={(id) => setOpen(find(id))}
            onRemove={(id) => {
              const file = find(id);
              if (file !== null) onRemove(file);
            }}
          />
        )}
        {task.canAttach ? (
          <Text tone="faint" size="xs" block>
            {t('shots.hint')}
          </Text>
        ) : null}
      </Part>
      <ShotView shot={open === null ? null : { src: src(open), name: open.name }} original={t('shots.original')} close={t('shots.close')} onClose={() => setOpen(null)} />
    </ShotDrop>
  );
}
