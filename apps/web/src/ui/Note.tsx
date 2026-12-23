import type { ReactNode } from 'react';
import { cx } from './cx.js';

export type NoteTone = 'info' | 'turn' | 'ok' | 'stop';

const TONE_CLASS: Record<NoteTone, string> = {
  info: 'bg-sunken text-text-2',
  turn: 'bg-turn-bg text-turn',
  ok: 'bg-ok-bg text-ok',
  stop: 'bg-stop-bg text-stop',
};

/**
 * 상태를 알리는 한 줄. turn은 사람의 확인을 기다릴 때만 쓴다. action에는 단추를 둔다.
 * 화면에 늘 있는 안내는 note로, stop은 바로 읽어 주도록 alert로 알린다. 방금 바뀐 것을 알릴 때는 live를 준다.
 * 사람이 적은 사유처럼 줄을 바꿔 적은 글은 줄바꿈을 그대로 보인다.
 * standing은 보류처럼 화면을 열 때부터 있던 멈춤이다. 색은 stop이지만 끼어들어 읽지 않도록 note로 둔다.
 */
export function Note({ tone = 'info', live = false, standing = false, action, children }: { tone?: NoteTone; live?: boolean; standing?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2 text-sm leading-snug', TONE_CLASS[tone])} role={tone === 'stop' && !standing ? 'alert' : live ? 'status' : 'note'}>
      <p className="min-w-0 flex-1 whitespace-pre-line">{children}</p>
      {action}
    </div>
  );
}

/** 내용이 없을 때의 안내. 무엇을 하면 채워지는지 적고, 할 수 있으면 action에 단추를 둔다. */
export function EmptyNote({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-4 py-6 text-base text-text-2">
      <p>{children}</p>
      {action}
    </div>
  );
}
