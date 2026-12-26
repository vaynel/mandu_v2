import { describe, expect, it } from 'vitest';
import { looksSame, stripHidden } from '../src/lib/visible.js';

describe('stripHidden', () => {
  it('방향을 바꾸거나 폭이 없거나 빈칸처럼 보이는 문자를 뺀다', () => {
    for (const code of [0x200b, 0x202e, 0x2066, 0x2069, 0x2800, 0x3164, 0xfeff, 0xfff9, 0x13430, 0x1bca0, 0x1d173, 0xe0041]) expect(stripHidden(`가${String.fromCodePoint(code)}나`), code.toString(16)).toBe('가나');
  });

  it('그림 글자를 잇고 꾸미는 문자는 그림 글자 뒤에서만 남기고, 두 번 빼도 같다', () => {
    for (const text of ['👨‍👩‍👧', '❤️‍🔥', '👍🏽', '1️⃣', '™️']) expect(stripHidden(text)).toBe(text);
    expect(stripHidden('가\u200d나\ufe0f다')).toBe('가나다');
    expect(stripHidden('😀\u200d\u200d\u200d끝')).toBe('😀\u200d끝');
    for (const text of ['가\ufe0f\u200d나', '😀\u200b\u200d나']) expect(stripHidden(stripHidden(text))).toBe(stripHidden(text));
  });
});

describe('looksSame', () => {
  it('빈칸의 종류와 수, 글자를 저장하는 방식만 다르면 눈에 같아 보이는 것이다', () => {
    for (const [a, b] of [['가 나', '가\u00a0나'], ['가나 ', '가나'], ['한글'.normalize('NFD'), '한글'], ['가  나', '가 나']] as const) expect(looksSame(a, b)).toBe(true);
    expect(looksSame('가나', '가나')).toBe(false);
    expect(looksSame('허용', '금지')).toBe(false);
  });
});
