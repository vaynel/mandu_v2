import type { MouseEventHandler } from 'react';
import { cx, focusClass } from './cx.js';
import { RATIO_WIDTH, ratioSlots } from './ratioSlots.js';

export type RatioTone = 'inverse' | 'turn' | 'ok' | 'line';
export interface RatioPart {
  key: string;
  tone: RatioTone;
  name: string;
  value: number;
  href: string;
}

const FILL_CLASS: Record<RatioTone, string> = { inverse: 'fill-inverse', turn: 'fill-turn', ok: 'fill-ok', line: 'fill-line-strong' };
const MARK_CLASS: Record<RatioTone, string> = { inverse: 'bg-inverse', turn: 'bg-turn', ok: 'bg-ok', line: 'bg-line-strong' };

/**
 * 비율 막대. 전체를 이루는 몇 가지의 비율을 막대 하나로 보이고, 아래에 이름과 건수를 적는다. 이름을 누르면 그것의 목록으로 간다.
 * 막대는 그림 하나이며 label(모든 이름과 건수)로 읽힌다. 0인 것은 막대에 칸이 없고 이름과 0은 남는다. 작은 값도 칸이 보인다.
 */
export function Ratio({ label, parts, onNavigate }: { label: string; parts: RatioPart[]; onNavigate?: MouseEventHandler<HTMLAnchorElement> }) {
  const slots = ratioSlots(parts.map((part) => part.value));
  return (
    <div>
      <div className="mt-1 h-2 overflow-hidden rounded-full">
        <svg className="block size-full" viewBox={`0 0 ${RATIO_WIDTH} 1`} preserveAspectRatio="none" role="img" aria-label={label}>
          {parts.map((part, index) => {
            const slot = slots[index];
            return slot === null || slot === undefined ? null : <rect key={part.key} className={cx(FILL_CLASS[part.tone])} x={slot.x} y="0" width={slot.width} height="1" />;
          })}
        </svg>
      </div>
      <ul className="flex flex-wrap justify-between gap-x-2">
        {parts.map((part) => (
          <li key={part.key}>
            <a className={cx('group flex min-h-ctl-lg items-center gap-1.5 rounded-sm text-sm text-text-2 pointer-coarse:min-h-touch', focusClass)} href={part.href} onClick={onNavigate}>
              <span className={cx('size-2 flex-none rounded-xs', MARK_CLASS[part.tone])} aria-hidden="true" />
              <span className="underline-offset-2 group-hover:underline">{part.name}</span>
              <strong className="text-base font-semibold text-text">{part.value}</strong>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
