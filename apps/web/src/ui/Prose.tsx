import { Fragment, type MouseEventHandler } from 'react';
import { cx, focusClass } from './cx.js';

/** 글 안의 한 조각. href가 있으면 링크다. external은 다른 사이트로 가는 링크이며 새 창으로 연다. */
export type ProseInline = { text: string; href?: string; external?: boolean };

export type ProseBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; parts: ProseInline[] }
  /** numbers는 번호 목록에서 사람이 적은 번호. 다시 매기지 않고 그대로 보인다. */
  | { kind: 'list'; ordered: boolean; items: ProseInline[][]; numbers?: number[] }
  /** 줄과 칸을 맞춰 적은 자료. 글자 폭이 같은 글꼴로 적은 그대로 보인다. */
  | { kind: 'data'; text: string };

const linkClass = 'rounded-sm text-accent underline underline-offset-2';
const listClass = 'flex flex-col gap-1.5 pl-6 marker:text-text-3 marker:tabular-nums';

function Inline({ parts, onNavigate }: { parts: ProseInline[]; onNavigate: MouseEventHandler<HTMLAnchorElement> | undefined }) {
  return parts.map((part, index) =>
    part.href === undefined ? (
      <Fragment key={index}>{part.text}</Fragment>
    ) : part.external === true ? (
      <a key={index} className={cx(linkClass, focusClass)} href={part.href} target="_blank" rel="noopener noreferrer">
        {part.text}
      </a>
    ) : (
      <a key={index} className={cx(linkClass, focusClass)} href={part.href} onClick={onNavigate}>
        {part.text}
      </a>
    ),
  );
}

/**
 * 사람이 적은 긴 글을 읽는 모양. 소제목은 굵게, 목록은 항목별로, 자료는 적은 그대로 보이고 긴 줄은 옆으로 민다.
 * 글이 없으면 empty를 보인다. heading은 소제목의 단계다. 제목 단계를 건너뛰지 않게 바로 위 제목(패널은 h2, 작은 묶음은 h3)의 다음 단계를 준다. onNavigate는 같은 사이트의 링크를 눌렀을 때 부른다.
 */
export function Prose({ blocks, empty, heading: Heading = 'h4', onNavigate }: { blocks: ProseBlock[]; empty: string; heading?: 'h3' | 'h4'; onNavigate?: MouseEventHandler<HTMLAnchorElement> }) {
  if (blocks.length === 0) return <p className="text-base text-text-3">{empty}</p>;
  return (
    <div className="flex max-w-prose min-w-0 flex-col gap-2 text-base leading-normal wrap-anywhere text-text">
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          return (
            <Heading key={index} className="mt-2 font-semibold first:mt-0">
              {block.text}
            </Heading>
          );
        }
        if (block.kind === 'data') {
          return (
            // 긴 줄은 자르지 않고 옆으로 밀어서 본다. 키보드로도 밀 수 있게 초점을 받는다.
            <pre key={index} className={cx('m-0 max-w-full overflow-x-auto rounded-md bg-sunken px-4 py-3 font-mono text-sm leading-normal wrap-normal whitespace-pre text-text', focusClass)} tabIndex={0}>
              {block.text}
            </pre>
          );
        }
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={index} className={cx(listClass, block.ordered ? 'list-decimal' : 'list-disc')}>
              {block.items.map((item, at) => (
                // 번호는 다시 매기지 않고 적은 번호를 그대로 쓴다. 6번부터 적은 목록은 6번부터 보인다.
                <li key={at} className="pl-0.5 whitespace-pre-wrap" value={block.numbers?.[at]}>
                  <Inline parts={item} onNavigate={onNavigate} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={index} className="whitespace-pre-wrap">
            <Inline parts={block.parts} onNavigate={onNavigate} />
          </p>
        );
      })}
    </div>
  );
}
