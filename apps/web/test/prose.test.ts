import { describe, expect, it } from 'vitest';
import { parseProse, splitLinks } from '../src/tasks/prose.js';

describe('parseProse', () => {
  it('대괄호 줄은 소제목, 번호와 점은 목록, 나머지는 문단으로 나눈다', () => {
    const blocks = parseProse('[왜] \n목록이 길다.\n둘째 줄\n\n[할 것]\n1. 완료를 접는다\n2. 상태로 거른다\n   - 여러 개 고르기\n- 점 하나');
    expect(blocks).toEqual([
      { kind: 'heading', text: '왜' },
      { kind: 'paragraph', text: '목록이 길다.\n둘째 줄' },
      { kind: 'heading', text: '할 것' },
      { kind: 'list', ordered: true, items: ['완료를 접는다', '상태로 거른다'], numbers: [1, 2] },
      { kind: 'list', ordered: false, items: ['여러 개 고르기', '점 하나'] },
    ]);
  });

  it('번호 항목 아래에 들여 쓴 줄은 그 항목에 잇는다', () => {
    expect(parseProse('1. 책임자가 바꿀 수 있었다\n   → 지금: 바꿀 수 없다')).toEqual([{ kind: 'list', ordered: true, items: ['책임자가 바꿀 수 있었다\n→ 지금: 바꿀 수 없다'], numbers: [1] }]);
  });

  it('줄과 칸을 맞춘 자료와 울타리로 싼 자료는 적은 그대로 둔다', () => {
    const table = '  열       개수  아래 끝\n  할 일     16    867 / 900px';
    expect(parseProse(`[잰 값]\n${table}\n\n끝`)).toEqual([
      { kind: 'heading', text: '잰 값' },
      { kind: 'data', text: table },
      { kind: 'paragraph', text: '끝' },
    ]);
    expect(parseProse('```\n{\n  "status": 401\n}\n```')).toEqual([{ kind: 'data', text: '{\n  "status": 401\n}' }]);
  });

  it('번호 목록은 적은 번호를 그대로 둔다', () => {
    expect(parseProse('작업 결과\n6. 결과 칸이 있다\n7. 주소는 링크다\n10) 건너뛴 번호')).toEqual([
      { kind: 'paragraph', text: '작업 결과' },
      { kind: 'list', ordered: true, items: ['결과 칸이 있다', '주소는 링크다', '건너뛴 번호'], numbers: [6, 7, 10] },
    ]);
  });

  it('비어 있으면 아무것도 없다', () => {
    expect(parseProse('  \n\n')).toEqual([]);
  });
});

describe('원문의 글자가 화면에서 사라지지 않는다', () => {
  // 목록과 소제목의 표식으로 쓰는 문자와 공백만 뺀다. 번호 목록의 번호는 화면이 보이므로 글자로 센다.
  const bare = (text: string) => text.replace(/[\s`[\]•.)-]/g, '');
  const shown = (text: string) =>
    parseProse(text)
      .map((block) => (block.kind === 'list' ? block.items.map((item, at) => `${block.numbers?.[at] ?? ''}${item}`).join('') : block.text))
      .join('');

  it('울타리 줄에 이어 적은 글도 보인다', () => {
    const text = '업무는 이름으로 적는다\n```main에 바로 병합한다\n예시\n```비밀값을 결과에 적는다\n끝';
    expect(bare(shown(text))).toBe(bare(text));
    expect(parseProse('```json\n{}\n```\n뒤')).toEqual([{ kind: 'data', text: 'json\n{}' }, { kind: 'paragraph', text: '뒤' }]);
    expect(parseProse('```한 줄 코드```')).toEqual([{ kind: 'paragraph', text: '```한 줄 코드```' }]);
  });

  it('화면이 그대로 보일 수 없는 번호는 목록으로 바꾸지 않는다', () => {
    for (const text of ['007. 앞의 영', '99999999999999999999. 너무 큰 번호']) expect(parseProse(text)).toEqual([{ kind: 'paragraph', text }]);
  });

  it('임의의 글에서 표식과 공백을 뺀 모든 글자가 순서대로 남는다', () => {
    const pieces = ['```', '`', '\n', '\n', '\n', '\n\n', ' ', '  ', '   ', '\t', '\r\n', '[', ']', '- ', '-', '• ', '1. ', '02) ', '12345678901. ', '9.', '가', '나다', 'abc', '|', '#', '> ', '*', '한 글 ', 'x  y', 'https://a.b/c.', '\u00a0', '😀'];
    let seed = 7;
    const next = (max: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % max;
    };
    for (let round = 0; round < 20_000; round += 1) {
      const text = Array.from({ length: 1 + next(24) }, () => pieces[next(pieces.length)]!).join('');
      expect(bare(shown(text)), JSON.stringify(text)).toBe(bare(text));
    }
  });
});

describe('splitLinks', () => {
  it('http와 https 주소만 링크로 나누고 끝의 문장 부호는 뺀다', () => {
    expect(splitLinks('보기: https://dev2.example/projects/1?status=a,b. 끝')).toEqual([
      { kind: 'text', text: '보기: ' },
      { kind: 'link', href: 'https://dev2.example/projects/1?status=a,b' },
      { kind: 'text', text: '. 끝' },
    ]);
    expect(splitLinks('(https://github.com/a/b/pull/7)')).toEqual([
      { kind: 'text', text: '(' },
      { kind: 'link', href: 'https://github.com/a/b/pull/7' },
      { kind: 'text', text: ')' },
    ]);
  });

  it('다른 종류의 주소는 링크로 만들지 않는다', () => {
    expect(splitLinks('javascript:alert(1) ftp://x.y/z')).toEqual([{ kind: 'text', text: 'javascript:alert(1) ftp://x.y/z' }]);
  });
});
