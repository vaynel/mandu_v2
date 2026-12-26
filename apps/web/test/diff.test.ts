import { describe, expect, it } from 'vitest';
import { diffLines } from '../src/lib/diff.js';

describe('diffLines', () => {
  it('같은 글이면 바뀐 곳이 없다. 줄바꿈의 표기만 다른 것은 같은 글이다', () => {
    expect(diffLines('가\n나', '가\n나')).toEqual([]);
    expect(diffLines('가\r\n나', '가\n나')).toEqual([]);
  });

  it('바뀐 줄만 자리와 함께 돌려준다', () => {
    expect(diffLines('첫째\n둘째\n셋째\n넷째', '첫째\n둘째 고침\n셋째\n넷째\n다섯째')).toEqual([
      { line: 2, from: ['둘째'], to: ['둘째 고침'] },
      { line: 5, from: [], to: ['다섯째'] },
    ]);
    expect(diffLines('가\n나\n다', '가\n다')).toEqual([{ line: 2, from: ['나'], to: [] }]);
  });

  it('새 글과 없어진 글은 모든 줄이 바뀐 것이다. 빈 줄도 빠뜨리지 않는다', () => {
    expect(diffLines('', '가\n\n나')).toEqual([{ line: 1, from: [], to: ['가', '', '나'] }]);
    expect(diffLines('가', '')).toEqual([{ line: 1, from: ['가'], to: [] }]);
  });

  it('바뀐 곳을 원래 글에 적용하면 새 글이 된다', () => {
    const pick = (seed: number) => Array.from({ length: 30 }, (_, n) => 'abcd'[(seed * (n + 3) * 7 + n * n) % 4]!);
    for (let seed = 1; seed < 40; seed += 1) {
      const [before, after] = [pick(seed), pick(seed + 5)];
      const hunks = diffLines(before.join('\n'), after.join('\n'));
      const removed = hunks.flatMap((hunk) => hunk.from);
      const added = hunks.flatMap((hunk) => hunk.to);
      const kept = (lines: string[], cut: string[]) => cut.reduce((left, line) => (left.splice(left.indexOf(line), 1), left), [...lines]).sort();
      expect(kept(before, removed)).toEqual(kept(after, added));
    }
  });

  it('줄이 아주 많아도 한 덩어리로 보이고 빠뜨리지 않는다', () => {
    const many = (mark: string) => Array.from({ length: 5000 }, (_, n) => `${mark}${n}`).join('\n');
    const [hunk, ...rest] = diffLines(many('가'), many('나'));
    expect([rest.length, hunk!.from.length, hunk!.to.length]).toEqual([0, 5000, 5000]);
  });
});
