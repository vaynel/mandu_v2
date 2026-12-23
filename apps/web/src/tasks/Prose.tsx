import { onLinkClick } from '../lib/router.js';
import { Prose as ProseText, type ProseBlock, type ProseInline } from '../ui/Prose.js';
import { parseProse, splitLinks } from './prose.js';

/** 글 안의 주소를 누를 수 있는 링크로 바꾼다. 같은 사이트의 주소는 화면만 바꾸고, 다른 사이트는 새 창으로 연다. */
function withLinks(text: string): ProseInline[] {
  return splitLinks(text).map((part) => (part.kind === 'text' ? { text: part.text } : { text: part.href, href: part.href, external: new URL(part.href).origin !== window.location.origin }));
}

/**
 * 업무의 글을 읽는 화면. 적은 글을 고치지 않고 모양만 살린다:
 * [소제목]은 굵게, 번호와 점 목록은 항목별로, 줄과 칸을 맞춘 자료는 적은 그대로.
 */
export function Prose({ text, empty, heading }: { text: string; empty: string; /** 소제목의 단계. 패널 바로 아래에 두면 h3 */ heading?: 'h3' | 'h4' }) {
  const blocks: ProseBlock[] = parseProse(text).map((block) => {
    if (block.kind === 'paragraph') return { kind: 'paragraph', parts: withLinks(block.text) };
    if (block.kind === 'list') return { ...block, items: block.items.map(withLinks) };
    return block;
  });
  return <ProseText blocks={blocks} empty={empty} heading={heading ?? 'h4'} onNavigate={onLinkClick} />;
}
