/* 비율 막대의 칸을 나누는 계산. 막대의 폭을 RATIO_WIDTH로 두고 센다. */

export const RATIO_WIDTH = 1000;
/** 칸 사이의 틈. 360px 막대에서 약 2px이다. */
const GAP = 6;
/** 값이 아주 작아도 보이는 가장 좁은 폭. 360px 막대에서 약 9px이다. */
const MIN = 25;

/**
 * 값마다 칸의 자리(x)와 폭(width). 0인 값은 칸이 없다(null).
 * 작은 값은 MIN까지 넓히고, 그만큼은 넓은 칸들이 비율대로 나눠 줄인다. 폭의 합과 틈은 늘 막대를 꼭 채운다.
 */
export function ratioSlots(values: number[]): Array<{ x: number; width: number } | null> {
  const shown = values.filter((value) => value > 0);
  const room = RATIO_WIDTH - GAP * Math.max(0, shown.length - 1);
  // 좁은 칸을 넓히면 다른 칸이 MIN보다 좁아질 수 있어, 더 넓힐 것이 없을 때까지 되풀이한다.
  const small = new Set<number>();
  const unit = () => {
    const rest = values.reduce((sum, value, index) => (small.has(index) ? sum : sum + value), 0);
    return rest === 0 ? 0 : (room - MIN * small.size) / rest;
  };
  for (;;) {
    const scale = unit();
    const next = values.findIndex((value, index) => value > 0 && !small.has(index) && value * scale < MIN);
    if (next === -1) break;
    small.add(next);
  }
  const scale = unit();
  let x = 0;
  return values.map((value, index) => {
    if (value <= 0) return null;
    const slot = { x, width: small.has(index) ? MIN : value * scale };
    x += slot.width + GAP;
    return slot;
  });
}
