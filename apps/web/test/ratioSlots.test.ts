import { describe, expect, it } from 'vitest';
import { RATIO_WIDTH, ratioSlots } from '../src/ui/ratioSlots.js';

/* 비율 막대의 칸 계산. */

const widths = (values: number[]) => ratioSlots(values).map((slot) => (slot === null ? null : slot.width));
/** 마지막 칸의 오른쪽 끝. 막대를 꼭 채워야 한다. */
const end = (values: number[]) => Math.max(...ratioSlots(values).map((slot) => (slot === null ? 0 : slot.x + slot.width)));

describe('비율 막대의 칸', () => {
  it('비율대로 나누고 막대를 꼭 채운다', () => {
    const [half, quarter, rest] = widths([2, 1, 1]) as number[];
    expect(half! / quarter!).toBeCloseTo(2);
    expect(quarter).toBe(rest);
    for (const values of [[2, 1, 1], [49, 1, 2, 13], [5000, 1, 1, 1], [0, 0, 7, 0], [1, 1000, 1, 30]]) expect(end(values)).toBeCloseTo(RATIO_WIDTH);
  });

  it('0인 값은 칸이 없고 틈도 만들지 않는다', () => {
    expect(ratioSlots([0, 0, 7, 0])).toEqual([null, null, { x: 0, width: RATIO_WIDTH }, null]);
    expect(ratioSlots([0, 0, 0, 0])).toEqual([null, null, null, null]);
  });

  it('아주 작은 값도 보이는 폭을 갖고, 칸이 겹치거나 음수가 되지 않는다', () => {
    for (const values of [[5000, 1, 1, 1], [1000, 26, 26, 1], [1, 100_000, 0, 1]]) {
      const slots = ratioSlots(values).filter((slot) => slot !== null);
      for (const [index, slot] of slots.entries()) {
        expect(slot.width).toBeGreaterThanOrEqual(25 - 1e-9);
        if (index > 0) expect(slot.x).toBeGreaterThan(slots[index - 1]!.x + slots[index - 1]!.width);
      }
    }
  });
});
