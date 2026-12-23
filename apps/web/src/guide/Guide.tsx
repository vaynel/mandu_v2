import type { ReactNode } from 'react';
import { Elements } from './Elements.js';
import { ElementsBoard } from './ElementsBoard.js';
import { ElementsTask } from './ElementsTask.js';
import { PAIRS, TOKENS, type Token } from './tokens.gen.js';

/* 디자인 가이드의 견본 화면. 값은 styles/theme.css에서 만들어 낸 목록을 그대로 보여 준다.
   밝은 화면과 어두운 화면을 나란히 놓아 같은 이름의 두 값을 한눈에 비교한다. */

const MODES = [
  { key: 'light', label: '밝은 화면' },
  { key: 'dark', label: '어두운 화면' },
] as const;

const of = (kind: string): Token[] => TOKENS.filter((token) => token.kind === kind);

function groupsOf(tokens: Token[]): Array<[string, Token[]]> {
  const groups = new Map<string, Token[]>();
  for (const token of tokens) groups.set(token.group, [...(groups.get(token.group) ?? []), token]);
  return [...groups];
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-lg leading-tight font-semibold text-text">{title}</h2>
        {note === undefined ? null : <p className="max-w-prose text-sm leading-normal text-text-2">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** 같은 내용을 밝은 화면과 어두운 화면으로 나란히 그린다. 좁은 화면에서는 위아래로 놓는다. */
function BothModes({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {MODES.map((mode) => (
        <div key={mode.key} data-theme={mode.key} data-testid={`guide-${mode.key}`} className="flex flex-col gap-4 rounded-xl bg-bg p-4 shadow-line">
          <p className="text-xs leading-tight font-medium text-text-3">{mode.label}</p>
          {children}
        </div>
      ))}
    </div>
  );
}

function Colors() {
  return (
    <BothModes>
      {groupsOf(of('color')).map(([group, tokens]) => (
        <div key={group} className="flex flex-col gap-2">
          <h3 className="text-sm leading-tight font-semibold text-text">{group.replace(/^색: /, '')}</h3>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {tokens.map((token) => (
              <li key={token.name} className="flex min-w-0 flex-col gap-1">
                <span className={`h-ctl-lg rounded-md shadow-line ${token.sample ?? ''}`} />
                <span className="truncate font-mono text-xs leading-tight text-text">{token.name}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </BothModes>
  );
}

/** 색을 실제로 쓰는 모양의 예. 요소 컴포넌트가 생기면 그 컴포넌트로 바꾼다. */
function Usage() {
  const rowClass = 'flex flex-wrap items-center gap-x-4 gap-y-2';
  const itemClass = 'flex items-center gap-1.5 text-sm leading-tight text-text';
  const dotClass = 'size-2 flex-none rounded-full';
  const buttonClass = 'flex h-ctl-md items-center rounded-md px-3 text-sm leading-tight font-medium';
  const noteClass = 'rounded-md px-3 py-2 text-sm leading-snug';
  const avatarClass = 'flex size-6 flex-none items-center justify-center bg-sunken text-xs leading-tight font-medium text-text-2 shadow-line';
  return (
    <BothModes>
      <dl className="flex flex-col gap-4 rounded-lg bg-surface p-4 shadow-card">
        <div className="flex flex-col gap-2">
          <dt className="text-xs leading-tight text-text-3">업무 상태</dt>
          <dd className={rowClass}>
            <span className={itemClass}><span className={`${dotClass} border border-mark`} />할 일</span>
            <span className={itemClass}><span className={`${dotClass} bg-accent`} />진행 중</span>
            <span className={itemClass}><span className={`${dotClass} bg-turn`} />리뷰 중</span>
            <span className={itemClass}><span className={`${dotClass} bg-ok`} />완료</span>
          </dd>
        </div>
        <div className="flex flex-col gap-2">
          <dt className="text-xs leading-tight text-text-3">우선순위</dt>
          <dd className={rowClass}>
            <span className={itemClass}><span className={`${dotClass} bg-stop`} />긴급</span>
            <span className={itemClass}><span className={`${dotClass} bg-text`} />높음</span>
            <span className={itemClass}><span className={`${dotClass} bg-mark`} />낮음</span>
          </dd>
        </div>
        <div className="flex flex-col gap-2">
          <dt className="text-xs leading-tight text-text-3">단추</dt>
          <dd className={rowClass}>
            <span className={`${buttonClass} bg-inverse text-on-inverse`}>저장</span>
            <span className={`${buttonClass} bg-turn text-on-inverse`}>승인</span>
            <span className={`${buttonClass} bg-surface text-text shadow-line-strong`}>취소</span>
            <span className={`${buttonClass} text-stop shadow-line-strong`}>삭제</span>
            <span className="text-sm leading-tight text-accent underline">업무 열기</span>
          </dd>
        </div>
        <div className="flex flex-col gap-2">
          <dt className="text-xs leading-tight text-text-3">알림</dt>
          <dd className="flex flex-col gap-2">
            <span className={`${noteClass} bg-turn-bg text-turn`}>확인을 기다리는 수정 요청이 있습니다</span>
            <span className={`${noteClass} bg-ok-bg text-ok`}>리뷰를 통과했습니다</span>
            <span className={`${noteClass} bg-stop-bg text-stop`}>선행 업무가 끝나지 않아 시작할 수 없습니다</span>
            <span className={`${noteClass} bg-sunken text-text-2`}>보관한 프로젝트는 읽기만 할 수 있습니다</span>
          </dd>
        </div>
        <div className="flex flex-col gap-2">
          <dt className="text-xs leading-tight text-text-3">사람은 원, AI 팀원은 둥근 사각형</dt>
          <dd className={rowClass}>
            <span className={itemClass}><span className={`${avatarClass} rounded-full`}>재</span>사람</span>
            <span className={itemClass}><span className={`${avatarClass} rounded-sm`}>C</span>AI 팀원</span>
          </dd>
        </div>
      </dl>
    </BothModes>
  );
}

function Contrast() {
  return (
    <BothModes>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {PAIRS.map((pair) => (
          <li key={`${pair.text}-${pair.on}`} className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 shadow-line ${pair.onClass}`}>
            <span className={`truncate text-sm leading-snug font-medium ${pair.textClass}`}>
              {pair.text}, {pair.on}
            </span>
            <span className={`font-mono text-xs leading-snug ${pair.textClass}`}>
              <span className="dark:hidden">{pair.light.toFixed(2)}</span>
              <span className="hidden dark:inline">{pair.dark.toFixed(2)}</span>
            </span>
          </li>
        ))}
      </ul>
    </BothModes>
  );
}

function Scale({ kind, render }: { kind: string; render: (token: Token) => ReactNode }) {
  return (
    <ul className="flex flex-col gap-2 rounded-xl bg-surface p-4 shadow-card">
      {of(kind).map((token) => (
        <li key={token.name} className="flex items-center gap-4">
          <span className="w-16 flex-none font-mono text-xs leading-tight text-text-2">{token.name}</span>
          <span className="w-16 flex-none font-mono text-xs leading-tight text-text-3">{token.value.length > 12 ? '' : token.value}</span>
          <span className="flex min-w-0 flex-1 items-center overflow-hidden">{render(token)}</span>
        </li>
      ))}
    </ul>
  );
}

export function Guide() {
  return (
    <main data-theme="light" className="flex min-h-screen flex-col gap-10 bg-sunken px-4 py-8 font-sans text-base leading-normal text-text sm:px-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl leading-tight font-semibold">디자인 가이드 견본</h1>
        <p className="max-w-prose text-sm text-text-2">
          화면에서 쓸 수 있는 값을 모두 모았다. 여기에 없는 값은 쓸 수 없고, 쓰면 검사가 실패한다. 값의 쓰임은 저장소의 디자인 가이드 문서에 있다.
        </p>
      </header>

      <Section id="guide-color" title="색" note="색은 쓰임으로 이름 붙인다. 같은 뜻에는 같은 색 하나만 쓴다. 모두 열여덟 가지다.">
        <Colors />
      </Section>

      <Section id="guide-usage" title="색을 쓰는 곳" note="색은 다섯 가지 계열만 쓴다. 회색은 바탕과 글자, 주황은 사람 차례, 초록은 정상과 완료, 빨강은 멈춤과 위험, 파랑은 진행과 링크다.">
        <Usage />
      </Section>

      <Section id="guide-contrast" title="글자와 바탕의 대비" note="글자와 바탕의 짝은 대비가 4.5 이상, 점 같은 표식은 3 이상이어야 한다. 모자라면 검사가 실패한다.">
        <Contrast />
      </Section>

      <Section id="guide-spacing" title="여백과 크기" note="여백과 간격은 이 단계만 쓴다. ctl로 시작하는 값은 누르는 요소의 높이이고, touch는 모바일에서 누르는 영역의 최소 크기다.">
        <Scale kind="spacing" render={(token) => <span className={`h-3 flex-none rounded-xs bg-accent ${token.sample ?? ''}`} />} />
      </Section>

      <Section id="guide-text" title="글자 크기">
        <Scale kind="text" render={(token) => <span className={`truncate leading-tight ${token.sample ?? ''}`}>업무를 리뷰로 넘겼습니다 Aa 123</span>} />
      </Section>

      <Section id="guide-weight" title="글자 굵기">
        <Scale kind="font-weight" render={(token) => <span className={`text-md ${token.sample ?? ''}`}>업무를 리뷰로 넘겼습니다 Aa 123</span>} />
      </Section>

      <Section id="guide-radius" title="모서리">
        <Scale kind="radius" render={(token) => <span className={`size-10 flex-none bg-sunken shadow-line-strong ${token.sample ?? ''}`} />} />
      </Section>

      <Section id="guide-shadow" title="그림자" note="가는 선, 카드, 올림, 떠 있는 것의 순서로 높아진다.">
        <BothModes>
          <ul className="grid grid-cols-2 gap-6 p-2">
            {of('shadow').map((token) => (
              <li key={token.name} className={`flex h-16 items-center justify-center rounded-lg bg-surface font-mono text-xs text-text-2 ${token.sample ?? ''}`}>
                {token.name}
              </li>
            ))}
          </ul>
        </BothModes>
      </Section>

      <Section id="guide-elements" title="요소" note="화면은 여기 있는 요소만 쓴다. 새 요소가 필요하면 먼저 여기와 디자인 가이드 문서에 등록한다.">
        <div className="flex flex-col gap-10">
          <Elements />
          <ElementsBoard />
          <ElementsTask />
        </div>
      </Section>
    </main>
  );
}
