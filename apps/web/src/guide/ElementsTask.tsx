import { ImagePlus } from 'lucide-react';
import { useState } from 'react';
import { Who } from '../ui/Avatar.js';
import { Button } from '../ui/Button.js';
import { Change, ChangeList, Entries, Entry, Remark } from '../ui/Changes.js';
import { Diff, DiffPart } from '../ui/Diff.js';
import { Count } from '../ui/Count.js';
import { Flow, FlowDetail, FlowFact, FlowFacts, FlowHint, FlowLegend, FlowLine, type FlowStep } from '../ui/Flow.js';
import { Fold } from '../ui/Fold.js';
import { Panel } from '../ui/Panel.js';
import { Part } from '../ui/Part.js';
import { Prose, type ProseBlock } from '../ui/Prose.js';
import { ShotAdd, ShotDrop, Shots, ShotView } from '../ui/Shots.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { Track, type TrackStep } from '../ui/Track.js';
import { Line, Specimen } from './Elements.js';

/* 업무 상세에만 쓰는 요소의 견본. Elements.tsx의 Specimen과 Line을 쓴다. */

const NAMES = ['요건 확정', '작업', '리뷰'];
const STATE_TEXT = { done: '끝남', now: '현재', next: '예정' } as const;

/** at번째(0부터)가 지금 단계인 흐름. 단계 수를 넘으면 모두 끝난 것이다. */
function flowAt(at: number): FlowStep[] {
  return NAMES.map((name, index) => {
    const state = index < at ? 'done' : index === at ? 'now' : 'next';
    const gate = index === 2;
    return { key: name, name, shape: gate ? 'gate' : 'step', state, backTo: gate ? 2 : null, backLabel: '수정 요청', text: `${name}: ${STATE_TEXT[state]}` };
  });
}

/** 단계를 고를 수 있는 흐름도. open은 처음에 골라 둔 단계다. 고른 단계의 정보는 그림 아래에 펼친다. */
function FlowDemo({ id, at, open = null }: { id: string; at: number; open?: string | null }) {
  const [picked, setPicked] = useState<string | null>(open);
  const steps = flowAt(at);
  const step = steps.find((item) => item.key === picked);
  return (
    <Flow
      label="업무 흐름"
      alt={at < NAMES.length ? `3단계 가운데 ${NAMES[at]}` : '3단계를 모두 마침'}
      steps={steps}
      end={{ name: '완료', done: at >= NAMES.length }}
      focus={at}
      selected={step?.key ?? null}
      onSelect={(key) => setPicked((now) => (now === key ? null : key))}
      detailId={`${id}-detail`}
    >
      {step === undefined ? null : (
        <FlowDetail
          id={`${id}-detail`}
          label={`${step.name} 단계 정보`}
          title={step.name}
          tags={
            <>
              <Tag>{step.shape === 'gate' ? '판단' : '작업'}</Tag>
              <Tag tone={step.state === 'done' ? 'ok' : step.state === 'next' ? 'line' : step.shape === 'gate' ? 'turn' : 'neutral'}>{STATE_TEXT[step.state]}</Tag>
            </>
          }
        >
          {step.state === 'now' ? (
            <FlowFacts>
              <FlowFact label="책임자">
                <Who name="앨리스" none="미배정" />
              </FlowFact>
              <FlowFact label="이 단계에 온 시각" at="2026-12-23T05:03:00Z">
                12월 23일 오후 2:03
              </FlowFact>
            </FlowFacts>
          ) : null}
          {step.state === 'next' ? (
            <FlowHint>아직 오지 않은 단계입니다. 앞 단계를 넘기면 이 단계가 시작됩니다</FlowHint>
          ) : step.shape === 'gate' ? (
            <Entries ordered>
              <Entry tag={<Tag tone="line">수정 요청</Tag>} who="밥" extra="작업으로 되돌림" at="2026-12-23T04:10:00Z" time="12월 23일 오후 1:10">
                {null}
              </Entry>
            </Entries>
          ) : step.state === 'done' ? (
            <Entries ordered>
              <Entry tag={<Tag>넘김</Tag>} who="앨리스" extra="리뷰로 넘김" at="2026-12-23T05:03:00Z" time="12월 23일 오후 2:03">
                {null}
              </Entry>
            </Entries>
          ) : null}
        </FlowDetail>
      )}
    </Flow>
  );
}

/** 좁은 화면에서 쓰는 한 줄의 흐름. 단계를 고르면 정보가 아래에 펼쳐지고, 돌아가는 단계는 글로 적는다. */
function FlowLineDemo({ id, at, open = null }: { id: string; at: number; open?: string | null }) {
  const [picked, setPicked] = useState<string | null>(open);
  const steps = flowAt(at);
  const step = steps.find((item) => item.key === picked);
  return (
    <FlowLine label="업무 흐름" alt={at < NAMES.length ? `3단계 가운데 ${NAMES[at]}` : '3단계를 모두 마침'} steps={steps} end={{ name: '완료', done: at >= NAMES.length }} selected={picked} onSelect={(key) => setPicked((now) => (now === key ? null : key))} detailId={`${id}-detail`}>
      {step === undefined ? null : (
        <FlowDetail
          id={`${id}-detail`}
          label={`${step.name} 단계 정보`}
          title={step.name}
          tags={
            <>
              <Tag>{step.shape === 'gate' ? '판단' : '작업'}</Tag>
              <Tag tone={step.state === 'now' && step.shape === 'gate' ? 'turn' : step.state === 'done' ? 'ok' : step.state === 'next' ? 'line' : 'neutral'}>{STATE_TEXT[step.state]}</Tag>
            </>
          }
        >
          {step.shape === 'gate' ? <FlowHint>수정 요청이 나오면 작업 단계로 돌아갑니다</FlowHint> : <FlowHint>이 단계를 넘긴 기록이 남아 있지 않습니다</FlowHint>}
        </FlowDetail>
      )}
    </FlowLine>
  );
}

function trackAt(at: number): TrackStep[] {
  return flowAt(at).map((step) => ({ key: step.key, name: step.name, state: step.state, gate: step.shape === 'gate', before: `${STATE_TEXT[step.state]}: `, after: step.shape === 'gate' ? ' (판단 단계)' : undefined }));
}

const PROSE: ProseBlock[] = [
  { kind: 'heading', text: '바로 가서 보기' },
  { kind: 'paragraph', parts: [{ text: '견본 화면은 ' }, { text: 'https://example.com/guide', href: 'https://example.com/guide', external: true }, { text: ' 에서 본다.' }] },
  { kind: 'list', ordered: false, items: [[{ text: '색은 열여덟 가지만 쓴다' }], [{ text: '모양은 요소 폴더에서만 정한다' }]] },
  { kind: 'heading', text: '잰 값' },
  { kind: 'data', text: '  항목          값\n  응답 시간      120ms\n  화면 파일      284KB' },
  { kind: 'list', ordered: true, numbers: [3, 4], items: [[{ text: '셋째부터 적은 항목' }], [{ text: '넷째 항목' }]] },
];

const SHOTS = [
  { id: 'a', src: '/favicon.svg', name: '이전 화면.png', meta: '앨리스 12월 23일', openLabel: '이전 화면.png 크게 보기', removeLabel: '이전 화면.png 떼기' },
  { id: 'b', src: '/favicon.svg', name: '지금 화면.png', meta: '앨리스 12월 23일', openLabel: '지금 화면.png 크게 보기' },
];

function ShotsDemo() {
  const [open, setOpen] = useState<string | null>(null);
  const shot = SHOTS.find((item) => item.id === open) ?? null;
  return (
    <ShotDrop enabled onFiles={() => {}}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <ShotAdd label="그림 붙이기" accept="image/png" icon={<ImagePlus className="size-4" aria-hidden="true" />} onPick={() => {}} />
        </div>
        <Shots shots={SHOTS} onOpen={setOpen} onRemove={() => {}} />
      </div>
      <ShotView shot={shot} original="새 창에서 원본 보기" close="닫기" onClose={() => setOpen(null)} />
    </ShotDrop>
  );
}

export function ElementsTask() {
  return (
    <>
      <Specimen name="Text" title="짧은 글" note="요소 밖에 놓이는 설명과 덧붙임. 본문이나 제목에는 쓰지 않는다.">
        {() => (
          <>
            <Line label="색: 본문, 보통, 덜 중요한 것, 멈춤">
              <Text tone="text">앨리스</Text>
              <Text>12월 23일 마감</Text>
              <Text tone="faint">앨리스 님이 12월 23일에 등록</Text>
              <Text tone="stop">3일 지연</Text>
            </Line>
            <Line label="크기와 굵기">
              <Text size="xs">작게</Text>
              <Text size="sm">보통</Text>
              <Text size="base" tone="text" strong>
                굵게
              </Text>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Part" title="작은 묶음" note="패널 안을 작은 제목으로 나눈다. 제목 옆에 개수와 단추를 둘 수 있다.">
        {(mode) => (
          <>
            <Part id={`part-plain-${mode}`} title="목표">
              <Text tone="text" size="base" block>
                조직 계정으로 로그인할 수 있다.
              </Text>
            </Part>
            <Part id={`part-count-${mode}`} title="화면 그림" count={<Count value={2} />} action={<Button size="xs">그림 붙이기</Button>}>
              <Text tone="faint" block>
                붙인 그림이 없습니다.
              </Text>
            </Part>
          </>
        )}
      </Specimen>

      <Specimen name="Track" title="단계 줄" note="카드에서 이전, 현재, 다음 단계를 보인다. 끝난 단계와 지금 단계는 채우고 남은 단계는 선으로 그린다. 마름모는 판단 단계다.">
        {() => (
          <>
            <Line label="첫 단계">
              <div className="w-full max-w-search">
                <Track label="단계" steps={trackAt(0)} />
              </div>
            </Line>
            <Line label="가운데 단계">
              <div className="w-full max-w-search">
                <Track label="단계" steps={trackAt(1)} />
              </div>
            </Line>
            <Line label="판단 단계: 사람 차례">
              <div className="w-full max-w-search">
                <Track label="단계" steps={trackAt(2)} />
              </div>
            </Line>
            <Line label="모두 끝남">
              <div className="w-full max-w-search">
                <Track label="단계" steps={trackAt(3)} />
              </div>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Flow" title="흐름도" note="업무가 거치는 단계. 사각형은 작업, 마름모는 판단이며 점선은 돌아가는 길이다. 단계를 누르면 그 단계의 정보가 아래에 펼쳐진다. 좁은 화면의 업무 상세는 옆으로 밀지 않는 한 줄의 표식으로 보인다.">
        {(mode) => (
          <>
            <Panel id={`flow-now-${mode}`} title="작업 중" note={<FlowLegend step="작업" gate="판단(리뷰, 승인)" back="돌아가는 단계" />} flush>
              <FlowDemo id={`flow-now-${mode}`} at={1} />
            </Panel>
            <Panel id={`flow-gate-${mode}`} title="판단 단계: 사람 차례, 단계를 고름" flush>
              <FlowDemo id={`flow-gate-${mode}`} at={2} open="리뷰" />
            </Panel>
            <Panel id={`flow-done-${mode}`} title="모두 끝남, 지난 단계를 고름" flush>
              <FlowDemo id={`flow-done-${mode}`} at={3} open="작업" />
            </Panel>
            <Line label="좁은 화면의 한 줄 흐름: 작업 중, 판단 단계를 고름, 모두 끝남">
              <div className="flex w-full flex-col gap-3">
                <FlowLineDemo id={`line-now-${mode}`} at={1} />
                <FlowLineDemo id={`line-gate-${mode}`} at={2} open="리뷰" />
                <FlowLineDemo id={`line-done-${mode}`} at={3} />
              </div>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Prose" title="읽는 글" note="사람이 적은 긴 글. 소제목, 목록, 줄과 칸을 맞춘 자료, 주소를 적은 그대로 살려 보인다.">
        {() => (
          <>
            <Prose blocks={PROSE} empty="" />
            <Line label="글이 없을 때">
              <Prose blocks={[]} empty="작업 결과를 아직 적지 않았습니다" />
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Shots" title="그림 목록" note="업무에 붙인 화면 그림. 누르면 크게 보고, 끌어다 놓거나 붙여 넣어 더한다.">
        {() => <ShotsDemo />}
      </Specimen>

      <Specimen name="Changes" title="변경 기록" note="누가 언제 무엇을 바꿨는지 줄지어 보인다. 수정 이력과 수정 요청에 쓴다. AI 팀원이 한 것은 아바타와 AI 표시로 구분한다.">
        {(mode) => (
          <Panel id={`changes-${mode}`} title="수정 이력" note="4건" flush>
            <Entries ordered>
              <Entry tag={<Tag>버전 3</Tag>} who="앨리스" extra="밥 님의 요청을 승인" at="2026-12-23" time="12월 23일">
                <ChangeList>
                  <Change label="제목" from="결제 화면 고치기" to="결제 화면의 오류 문구 고치기" toLabel="다음으로 바뀜:" />
                  <Change label="목표" from="오류를 고친다" to="오류 문구를 사람이 읽는 말로 바꾼다" toLabel="다음으로 바뀜:" fold="내용을 고침" />
                </ChangeList>
              </Entry>
              <Entry tag={<Tag tone="turn">승인 대기</Tag>} who="밥" at="2026-12-22" time="12월 22일">
                <Remark>범위를 분명히 하면 좋겠습니다</Remark>
                <ChangeList>
                  <Change label="등록" to="결제 화면 고치기" toLabel="다음으로 바뀜:" />
                  <Change label="완료 조건" from="없음" to="오류마다 다음에 할 일이 적혀 있다" toLabel="다음으로 바뀜:" long />
                </ChangeList>
                <Remark by="앨리스 님이 반려">다음 주에 다시 봅니다</Remark>
              </Entry>
              <Entry tag={<Tag tone="ok">승인</Tag>} who="밥" at="2026-12-21" time="12월 21일">
                <ChangeList>
                  <Change label="마감" from="12월 24일" to="12월 26일" toLabel="다음으로 바뀜:" />
                </ChangeList>
                <Remark by="Claude 님이 승인" kind="ai">
                  요청한 대로 반영했습니다
                </Remark>
              </Entry>
              <Entry tag={<Tag>버전 2</Tag>} who="Claude" kind="ai" at="2026-12-20" time="12월 20일">
                <ChangeList>
                  <Change label="단계" from="리뷰" to="완료" toLabel="다음으로 바뀜:" />
                </ChangeList>
              </Entry>
            </Entries>
          </Panel>
        )}
      </Specimen>

      <Specimen name="Diff" title="변경 비교" note="변경 전후의 글을 줄 단위로 비교해 바뀐 곳만 보인다. 줄 앞의 -와 +, 묶음의 이름으로도 구분한다.">
        {() => (
          <div className="rounded-xl bg-surface p-4 shadow-card">
            <Diff>
              <DiffPart where="2번째 줄" from={['업무는 번호로 표시한다.']} to={['업무는 번호 대신 내용을 알 수 있는 이름으로 표시한다.', '', '번호는 끝에 적는다.']} fromLabel="변경 전" toLabel="변경 후" blank="(빈 줄)" />
              <DiffPart where="7번째 줄" from={['더 쓰지 않는 기준']} to={[]} fromLabel="변경 전" toLabel="변경 후" blank="(빈 줄)" />
              <DiffPart from={[]} to={['새 문서의 전체 내용']} fromLabel="변경 전" toLabel="등록할 내용" blank="(빈 줄)" />
            </Diff>
          </div>
        )}
      </Specimen>

      <Specimen name="Fold" title="접는 패널" note="넓은 화면에서는 늘 펼쳐 두고, 좁은 화면에서는 값 한 줄만 보이다가 누르면 펼친다.">
        {(mode) => (
          <Fold
            id={`fold-${mode}`}
            title="세부 정보"
            facts={
              <>
                <span>앨리스</span>
                <Text tone="stop" strong>
                  12월 20일 마감
                </Text>
                <span>높음</span>
              </>
            }
            footer={
              <Text tone="faint" block>
                보류, 삭제, 취소처럼 따로 두는 단추가 여기에 온다.
              </Text>
            }
          >
            <Text tone="text" size="base" block>
              책임자, 우선순위, 일정을 고치는 입력란이 여기에 온다.
            </Text>
          </Fold>
        )}
      </Specimen>
    </>
  );
}
