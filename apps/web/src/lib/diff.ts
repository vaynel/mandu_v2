/* 두 글을 줄 단위로 비교해 바뀐 곳만 돌려준다. 변경 요청을 승인하는 사람이 보는 비교라, 바뀐 줄을 빠뜨리거나 줄이지 않는다. */

export interface Hunk {
  /** 바뀐 곳이 시작하는 줄(1부터). 변경 전의 줄이고, 새로 더한 곳이면 변경 후의 줄이다. */
  line: number;
  from: string[];
  to: string[];
}

/** 줄의 짝을 맞춰 보는 가장 큰 칸 수. 넘으면 바뀐 곳 전체를 한 덩어리로 보인다. */
const MAX_CELLS = 4_000_000;

const linesOf = (text: string): string[] => (text === '' ? [] : text.replace(/\r\n?/g, '\n').split('\n'));

export function diffLines(before: string, after: string): Hunk[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const left = a.slice(start, endA);
  const right = b.slice(start, endB);
  if (left.length === 0 && right.length === 0) return [];
  if (left.length === 0 || right.length === 0 || (left.length + 1) * (right.length + 1) > MAX_CELLS) return [{ line: start + 1, from: left, to: right }];

  // 가장 긴 공통 줄을 뒤에서부터 센다.
  const width = right.length + 1;
  const common = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = left[i] === right[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const hunks: Hunk[] = [];
  let open: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      open = null;
      i += 1;
      j += 1;
      continue;
    }
    if (open === null) {
      open = { line: 0, from: [], to: [] };
      hunks.push(open);
    }
    if (j >= right.length || (i < left.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      if (open.from.length === 0) open.line = start + i + 1;
      open.from.push(left[i]!);
      i += 1;
    } else {
      if (open.from.length === 0 && open.to.length === 0) open.line = start + j + 1;
      open.to.push(right[j]!);
      j += 1;
    }
  }
  return hunks;
}
