/* 업무의 글(목표, 완료 조건, 작업 결과)을 읽기 좋게 나눈다.
   사람이 적은 글을 그대로 두고 모양만 읽는다: [소제목], 번호 목록과 점 목록, 줄과 칸을 맞춘 자료, 주소. */

export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  /** numbers는 번호 목록에서 사람이 적은 번호. 화면이 다시 매기지 않고 적은 번호를 그대로 보여 준다. */
  | { kind: 'list'; ordered: boolean; items: string[]; numbers?: number[] }
  /** 줄과 칸을 맞춰 적은 자료(표, API 응답, 로그). 글자 폭이 같은 글꼴로 적은 그대로 보여 준다. */
  | { kind: 'data'; text: string };

const HEADING = /^\[([^\]\n]{1,60})\]\s*$/;
// 화면이 적은 그대로 보일 수 있는 번호만 목록으로 본다. 앞에 0이 붙었거나 아주 큰 번호는 다른 숫자로 바뀌어 보이므로 문단으로 둔다.
const ORDERED = /^\s*(?:0|[1-9]\d{0,8})[.)]\s+/;
const BULLET = /^\s*[-•]\s+/;
/** 울타리를 여는 줄. 뒤에 이어 적은 글(자료의 이름)도 자료의 첫 줄로 보인다. 원문의 글자는 하나도 버리지 않는다. */
const FENCE = /^\s*```([^`]*)$/;
/** 울타리를 닫는 줄. 백틱만 있어야 한다. 뒤에 글이 있으면 자료의 한 줄이다. */
const FENCE_END = /^\s*```\s*$/;
/** 들여 쓰고 칸 사이를 두 칸 이상 띄운 줄은 칸을 맞춘 자료로 본다. */
const ALIGNED = /^\s{2,}\S.*\S\s{2,}\S/;

export function parseProse(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let index = 0;
  const last = () => blocks[blocks.length - 1];
  while (index < lines.length) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const name = fence[1]!.trim();
      const body: string[] = name === '' ? [] : [name];
      index += 1;
      while (index < lines.length && !FENCE_END.test(lines[index]!)) body.push(lines[index++]!);
      index += 1;
      blocks.push({ kind: 'data', text: body.join('\n') });
      continue;
    }
    index += 1;
    if (line.trim() === '') {
      // 빈 줄은 문단을 끊는다. 자료 안의 빈 줄은 자료가 이어질 때만 남긴다.
      const before = last();
      if (before?.kind === 'data' && ALIGNED.test(lines[index] ?? '')) before.text += '\n';
      else if (before?.kind === 'paragraph') blocks.push({ kind: 'paragraph', text: '' });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      blocks.push({ kind: 'heading', text: heading[1]! });
      continue;
    }
    const ordered = ORDERED.test(line);
    if (ordered || BULLET.test(line)) {
      const item = line.replace(ordered ? ORDERED : BULLET, '');
      const number = ordered ? Number(/\d+/.exec(line)![0]) : null;
      const before = last();
      if (before?.kind === 'list' && before.ordered === ordered) {
        before.items.push(item);
        if (number !== null) before.numbers!.push(number);
      } else {
        blocks.push(number === null ? { kind: 'list', ordered, items: [item] } : { kind: 'list', ordered, items: [item], numbers: [number] });
      }
      continue;
    }
    const before = last();
    if (ALIGNED.test(line)) {
      if (before?.kind === 'data') before.text += `\n${line}`;
      else blocks.push({ kind: 'data', text: line });
      continue;
    }
    // 목록 항목 아래에 들여 쓴 줄은 그 항목에 잇는다.
    if (before?.kind === 'list' && /^\s{2,}/.test(line)) {
      before.items[before.items.length - 1] += `\n${line.trim()}`;
      continue;
    }
    if (before?.kind === 'paragraph' && before.text !== '') before.text += `\n${line}`;
    else if (before?.kind === 'paragraph') before.text = line;
    else blocks.push({ kind: 'paragraph', text: line });
  }
  return blocks.filter((block) => block.kind !== 'paragraph' || block.text !== '');
}

export type Inline = { kind: 'text'; text: string } | { kind: 'link'; href: string };

/** 글 안의 주소를 찾아 나눈다. http와 https 주소만 링크로 만든다. 끝에 붙은 문장 부호는 주소에서 뺀다. */
export function splitLinks(text: string): Inline[] {
  const parts: Inline[] = [];
  const pattern = /https?:\/\/[^\s<>"'`]+/g;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    let href = match[0];
    const trailing = /[.,;:!?)\]}]+$/.exec(href)?.[0] ?? '';
    // 주소 안에 여는 괄호가 있으면 닫는 괄호는 주소의 일부다.
    if (trailing !== '' && !(trailing === ')' && href.includes('('))) href = href.slice(0, href.length - trailing.length);
    try {
      const url = new URL(href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    if (match.index > from) parts.push({ kind: 'text', text: text.slice(from, match.index) });
    parts.push({ kind: 'link', href });
    from = match.index + href.length;
  }
  if (from < text.length) parts.push({ kind: 'text', text: text.slice(from) });
  return parts;
}
