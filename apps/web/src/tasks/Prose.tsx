import { Fragment, type ReactNode } from 'react';
import { onLinkClick } from '../lib/router.js';
import { parseProse, splitLinks } from './prose.js';

/** 글 안의 주소를 누를 수 있는 링크로 바꾼다. 같은 사이트의 주소는 화면만 바꾸고, 다른 사이트는 새 창으로 연다. */
function withLinks(text: string): ReactNode {
  return splitLinks(text).map((part, index) => {
    if (part.kind === 'text') return <Fragment key={index}>{part.text}</Fragment>;
    const internal = new URL(part.href).origin === window.location.origin;
    return internal ? (
      <a key={index} className="prose__link" href={part.href} onClick={onLinkClick}>
        {part.href}
      </a>
    ) : (
      <a key={index} className="prose__link" href={part.href} target="_blank" rel="noopener noreferrer">
        {part.href}
      </a>
    );
  });
}

/**
 * 업무의 글을 읽는 화면. 적은 글을 고치지 않고 모양만 살린다:
 * [소제목]은 굵게, 번호와 점 목록은 항목별로, 줄과 칸을 맞춘 자료는 적은 그대로.
 */
export function Prose({ text, empty }: { text: string; empty: string }) {
  const blocks = parseProse(text);
  if (blocks.length === 0) return <p className="prose__empty">{empty}</p>;
  return (
    <div className="prose">
      {blocks.map((block, index) => {
        if (block.kind === 'heading') return <h5 key={index}>{block.text}</h5>;
        if (block.kind === 'data') {
          return (
            // 긴 줄은 자르지 않고 옆으로 밀어서 본다. 키보드로도 밀 수 있게 초점을 받는다.
            <pre key={index} className="prose__data" tabIndex={0}>
              {block.text}
            </pre>
          );
        }
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={index}>
              {block.items.map((item, at) => (
                // 번호는 다시 매기지 않고 적은 번호를 그대로 쓴다. 6번부터 적은 목록은 6번부터 보인다.
                <li key={at} value={block.numbers?.[at]}>
                  {withLinks(item)}
                </li>
              ))}
            </List>
          );
        }
        return <p key={index}>{withLinks(block.text)}</p>;
      })}
    </div>
  );
}
