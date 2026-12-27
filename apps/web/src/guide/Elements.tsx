import { Bell, BookOpen, Calendar, Clock, Columns3, Ellipsis, Inbox, List, MoreHorizontal, Plus, Search, SquareKanban } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ActionBar } from '../ui/ActionBar.js';
import { AppFrame, FrameLink, FrameSearch } from '../ui/AppFrame.js';
import { Avatar, Who } from '../ui/Avatar.js';
import { Brand, BrandMark } from '../ui/Brand.js';
import { Brief, BriefRow, BriefRows } from '../ui/Brief.js';
import { Button } from '../ui/Button.js';
import { Card } from '../ui/Card.js';
import { Checkbox } from '../ui/Checkbox.js';
import { Choice, Choices } from '../ui/Choice.js';
import { Code } from '../ui/Code.js';
import { Count } from '../ui/Count.js';
import { Dialog } from '../ui/Dialog.js';
import { Field } from '../ui/Field.js';
import { FilterBar, FilterButton, FilterChoices, FilterSelect, FilterToggle } from '../ui/Filter.js';
import { IconButton } from '../ui/IconButton.js';
import { Input, Select, Textarea } from '../ui/Input.js';
import { Menu, MenuItem } from '../ui/Menu.js';
import { NavTree } from '../ui/NavTree.js';
import { EmptyNote, Note } from '../ui/Note.js';
import { CenterPage, Page } from '../ui/Page.js';
import { PageFacts, PageHead } from '../ui/PageHead.js';
import { Panel } from '../ui/Panel.js';
import { Popover } from '../ui/Popover.js';
import { PriorityDot, PriorityLabel } from '../ui/PriorityDot.js';
import { Ratio, type RatioPart } from '../ui/Ratio.js';
import { Glyph, Row, Rows } from '../ui/Rows.js';
import { Segmented } from '../ui/Segmented.js';
import { Sheet } from '../ui/Sheet.js';
import { Spotlight, SpotlightMore, SpotlightRow } from '../ui/Spotlight.js';
import { type Status, StatusDot } from '../ui/StatusDot.js';
import { Table, TableCell, TableRow } from '../ui/Table.js';
import { Tabs } from '../ui/Tabs.js';
import { Tag } from '../ui/Tag.js';
import { Text } from '../ui/Text.js';
import { TextLink } from '../ui/TextLink.js';
import { Toast } from '../ui/Toast.js';

/* 요소 컴포넌트의 견본. apps/web/src/ui의 파일마다 Specimen이 하나씩 있어야 하고, 없으면 검사가 실패한다. */

const STATUS_NAMES: Array<[Status, string]> = [
  ['todo', '할 일'],
  ['active', '진행 중'],
  ['review', '리뷰 중'],
  ['done', '완료'],
  ['canceled', '취소'],
];

/** 요소 하나의 견본. name은 ui 폴더의 파일 이름이다. 밝은 화면과 어두운 화면에 같은 내용을 그린다. */
export function Specimen({ name, title, note, children }: { name: string; title: string; note: string; children: (mode: string) => ReactNode }) {
  return (
    <section aria-labelledby={`ui-${name}`} data-specimen={name} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={`ui-${name}`} className="text-md leading-tight font-semibold text-text">
          {title} <span className="font-mono text-xs font-normal text-text-3">{name}</span>
        </h3>
        <p className="max-w-prose text-sm text-text-2">{note}</p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {['light', 'dark'].map((mode) => (
          <div key={mode} data-theme={mode} className="flex min-w-0 flex-col gap-4 rounded-xl bg-bg p-4 shadow-line">
            {children(mode)}
          </div>
        ))}
      </div>
    </section>
  );
}

export function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs leading-tight text-text-3">{label}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>
    </div>
  );
}

/** 견본의 링크는 눌러도 화면을 옮기지 않는다. */
const stay = (event: { preventDefault(): void }) => event.preventDefault();
const ratioOf = (done: number, review: number, active: number, todo: number): RatioPart[] => [
  { key: 'done', tone: 'inverse', name: '완료', value: done, href: '/guide' },
  { key: 'review', tone: 'turn', name: '리뷰', value: review, href: '/guide' },
  { key: 'active', tone: 'ok', name: '진행', value: active, href: '/guide' },
  { key: 'todo', tone: 'line', name: '할 일', value: todo, href: '/guide' },
];

function TabsDemo({ id }: { id: string }) {
  type Key = 'detail' | 'result' | 'requests';
  const [tab, setTab] = useState<Key>('detail');
  return (
    <Tabs<Key>
      id={id}
      label="업무 내용 나눠 보기"
      active={tab}
      onChange={setTab}
      items={[
        { key: 'detail', label: '내용' },
        { key: 'result', label: '작업 결과', count: 3 },
        { key: 'requests', label: '수정 요청', count: 2, alert: true },
      ]}
    />
  );
}

function FilterDemo() {
  const [on, setOn] = useState<Status[]>(['active']);
  const [owner, setOwner] = useState('');
  const [priority, setPriority] = useState('');
  const picked = (owner === '' ? 0 : 1) + (priority === '' ? 0 : 1) + (on.length === 0 ? 0 : 1);
  return (
    <>
      <FilterBar label="업무 필터">
        <FilterSelect label="담당자" shown={owner === 'me' ? '나' : owner === 'none' ? '없음' : '전체'} active={owner !== ''} value={owner} onChange={(event) => setOwner(event.target.value)}>
          <option value="">전체</option>
          <option value="me">나</option>
          <option value="none">없음</option>
        </FilterSelect>
        {STATUS_NAMES.slice(0, 4).map(([status, label]) => (
          <FilterToggle key={status} pressed={on.includes(status)} onClick={() => setOn((now) => (now.includes(status) ? now.filter((item) => item !== status) : [...now, status]))}>
            <StatusDot status={status} />
            {label}
          </FilterToggle>
        ))}
      </FilterBar>
      <Line label="좁은 화면: 필터 창을 여는 단추. 켜진 필터의 수를 보인다">
        <FilterButton label="필터" name="필터" count={0} />
        <FilterButton label="필터" name={`필터, ${picked}개 켜짐`} count={picked} />
      </Line>
      <FilterChoices label="필터 창 안의 묶음: 우선순위">
        {[
          ['', '전체'],
          ['urgent', '긴급'],
          ['high', '높음'],
        ].map(([value, label]) => (
          <FilterToggle key={value} pressed={priority === value} onClick={() => setPriority(value!)}>
            {label}
          </FilterToggle>
        ))}
      </FilterChoices>
    </>
  );
}

function SheetDemo() {
  const [open, setOpen] = useState(false);
  const [due, setDue] = useState('');
  return (
    <>
      <Button aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        창 열기
      </Button>
      <Sheet
        open={open}
        title="필터"
        close="닫기"
        status={due === '' ? '12건 중 12건' : '12건 중 2건'}
        spread
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="quiet" size="lg" onClick={() => setDue('')}>
              모두 지우기
            </Button>
            <Button variant="primary" size="lg" onClick={() => setOpen(false)}>
              {due === '' ? 12 : 2}건 보기
            </Button>
          </>
        }
      >
        <FilterChoices label="마감">
          {[
            ['', '전체'],
            ['late', '지연'],
            ['today', '오늘'],
          ].map(([value, label]) => (
            <FilterToggle key={value} pressed={due === value} onClick={() => setDue(value!)}>
              {label}
            </FilterToggle>
          ))}
        </FilterChoices>
      </Sheet>
    </>
  );
}

function DialogDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>창 열기</Button>
      <Dialog
        open={open}
        title="업무를 삭제할까요?"
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>취소</Button>
            <Button variant="danger" onClick={() => setOpen(false)}>
              삭제
            </Button>
          </>
        }
      >
        <p>삭제하면 되돌릴 수 없습니다. 하위 업무 2건도 함께 삭제됩니다.</p>
      </Dialog>
    </>
  );
}

function MenuDemo({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState('normal');
  return (
    <div className="relative">
      <IconButton label="더 보기" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((now) => !now)}>
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </IconButton>
      {open ? (
        <Menu id={id} label="우선순위" onClose={() => setOpen(false)}>
          {[
            ['urgent', '긴급'],
            ['high', '높음'],
            ['normal', '보통'],
          ].map(([key, label]) => (
            <MenuItem key={key} checked={picked === key} onSelect={() => setPicked(key!)}>
              {label}
            </MenuItem>
          ))}
          <MenuItem danger onSelect={() => setOpen(false)}>
            삭제
          </MenuItem>
        </Menu>
      ) : null}
    </div>
  );
}

function ToastDemo() {
  const [message, setMessage] = useState<string | null>(null);
  return (
    <>
      <Button onClick={() => setMessage(message === null ? '업무를 리뷰로 넘겼습니다' : null)}>{message === null ? '알림 띄우기' : '알림 지우기'}</Button>
      <Toast message={message} />
    </>
  );
}

function ChoiceDemo() {
  const [value, setValue] = useState<string | null>('180');
  return (
    <div className="flex flex-col gap-4">
      <Choices label="재연결 주기" value={value} onChange={setValue}>
        <Choice value="180" title="180일" tag={<Tag>AI 권장</Tag>}>
          서버마다 1년에 두 번 다시 연결합니다.
        </Choice>
        <Choice value="90" title="90일">
          1년에 네 번 다시 연결합니다.
        </Choice>
        <Choice value="custom" title="직접 입력" extra={<Textarea aria-label="직접 입력" />}>
          선택지에 없는 답변을 작성합니다.
        </Choice>
      </Choices>
      <Choices label="고른 뒤 입력이 나오는 묶음" value="custom" onChange={() => {}}>
        <Choice value="custom" title="직접 입력" extra={<Textarea aria-label="결정 내용" defaultValue="120일" />} />
      </Choices>
      <Choices label="못 고르는 묶음" value={null} disabled onChange={() => {}}>
        <Choice value="a" title="보내는 중">
          보내는 동안에는 고를 수 없습니다.
        </Choice>
      </Choices>
    </div>
  );
}

export function Elements() {
  return (
    <>
      <Specimen name="Button" title="단추" note="한 화면에 주 단추는 하나만 둔다. 사람의 확인이나 결정은 주황, 지우기는 빨강이다.">
        {() => (
          <>
            <Line label="종류">
              <Button>보통</Button>
              <Button variant="primary">저장</Button>
              <Button variant="turn">승인</Button>
              <Button variant="danger">삭제</Button>
              <Button variant="quiet">조용한 단추</Button>
              <Button variant="quietDanger">나가기</Button>
            </Line>
            <Line label="크기: xs, sm, md, lg">
              <Button size="xs">추가</Button>
              <Button size="sm">추가</Button>
              <Button size="md">추가</Button>
              <Button size="lg">추가</Button>
            </Line>
            <Line label="그림과 함께, 못 누름, 링크">
              <Button variant="primary">
                <Plus className="size-4" aria-hidden="true" />
                업무 등록
              </Button>
              <Button disabled>보통</Button>
              <Button variant="primary" disabled>
                저장
              </Button>
              <Button href="/guide">링크 단추</Button>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="IconButton" title="아이콘 단추" note="그림만 있는 단추. 화면 읽기 프로그램이 읽을 이름을 반드시 준다.">
        {() => (
          <Line label="평소, 새 소식 있음, 못 누름">
            <IconButton label="검색">
              <Search className="size-4" aria-hidden="true" />
            </IconButton>
            <IconButton label="알림" badge>
              <Bell className="size-4" aria-hidden="true" />
            </IconButton>
            <IconButton label="더 보기" disabled>
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </IconButton>
          </Line>
        )}
      </Specimen>

      <Specimen name="TextLink" title="링크" note="글 안의 링크는 파랑과 밑줄. 목록의 제목처럼 줄 전체가 링크이면 본문 색으로 둔다.">
        {() => (
          <Line label="글 안의 링크, 조용한 링크">
            <TextLink href="/guide">디자인 가이드 문서</TextLink>
            <TextLink href="/guide" quiet>
              업무마다 흐름도의 단계 고치기
            </TextLink>
          </Line>
        )}
      </Specimen>

      <Specimen name="Input" title="입력" note="한 줄 입력, 여러 줄 입력, 하나 고르기. 높이와 테두리가 같다.">
        {(mode) => (
          <div className="flex flex-col gap-3">
            <Input aria-label="업무 제목" placeholder="업무 제목" />
            <Input aria-label="값이 있는 입력" defaultValue="디자인 가이드 생성" />
            <Input aria-label="잘못된 입력" defaultValue="2026-13-40" aria-invalid="true" />
            <Input aria-label="계정 코드" code defaultValue="b3fd-3012-8d98" />
            <Input aria-label="못 쓰는 입력" defaultValue="고칠 수 없음" disabled />
            <Select aria-label="우선순위" defaultValue="high">
              <option value="urgent">긴급</option>
              <option value="high">높음</option>
              <option value="normal">보통</option>
            </Select>
            <Textarea aria-label="목표" defaultValue={`[왜] 화면 요소가 화면마다 달라진다. (${mode})`} />
          </div>
        )}
      </Specimen>

      <Specimen name="Checkbox" title="체크" note="켜고 끄는 선택. 글자를 눌러도 켜진다.">
        {() => (
          <div className="flex flex-col gap-2">
            <Checkbox defaultChecked>리뷰 필수</Checkbox>
            <Checkbox hint="완료하기 전에 Wiki에 반영했는지 확인한다">문서 반영 필수</Checkbox>
            <Checkbox disabled>고칠 수 없는 선택</Checkbox>
          </div>
        )}
      </Specimen>

      <Specimen name="Choice" title="하나 고르기" note="설명을 읽고 하나를 고른다. 상자 어디를 눌러도 골라진다. 권장하는 것이 있어도 미리 고르지 않는다.">
        {() => <ChoiceDemo />}
      </Specimen>

      <Specimen name="Field" title="입력 묶음" note="입력의 이름, 설명과 오류를 한 묶음으로 둔다.">
        {(mode) => (
          <div className="flex flex-col gap-4">
            <Field label="제목" htmlFor={`f1-${mode}`} required="필수">
              <Input id={`f1-${mode}`} defaultValue="디자인 가이드 생성" />
            </Field>
            <Field label="마감일" htmlFor={`f2-${mode}`} hint="시작일보다 늦어야 한다" error="마감일이 시작일보다 빠릅니다">
              <Input id={`f2-${mode}`} defaultValue="2026-12-01" aria-invalid="true" />
            </Field>
          </div>
        )}
      </Specimen>

      <Specimen name="Filter" title="필터" note="필터 줄의 요소는 모두 같은 모양이다. 켜진 것은 색을 뒤집어 보인다. 업무 화면은 좁은 화면에서 필터 줄 대신 단추 하나를 두고, 아래에서 올라오는 창에서 고른다.">
        {() => <FilterDemo />}
      </Specimen>

      <Specimen name="Segmented" title="보기 전환" note="같은 내용을 다른 모양으로 본다. 주소가 바뀌므로 링크다.">
        {() => (
          <Line label="칸반이 켜진 모양">
            <Segmented
              label="보기"
              items={[
                { href: '/guide?view=board', label: '칸반', icon: <Columns3 className="size-4" aria-hidden="true" />, current: true },
                { href: '/guide?view=list', label: '목록', icon: <List className="size-4" aria-hidden="true" />, current: false },
                { href: '/guide?view=calendar', label: '달력', icon: <Calendar className="size-4" aria-hidden="true" />, current: false },
              ]}
              onNavigate={(event) => event.preventDefault()}
            />
          </Line>
        )}
      </Specimen>

      <Specimen name="Tabs" title="탭" note="한 화면의 내용을 나눠 본다. 좌우 화살표로 옮긴다. 사람이 확인할 것이 있으면 숫자가 주황이다.">
        {(mode) => (
          <>
            <TabsDemo id={`tabs-${mode}`} />
            <Line label="오른쪽 끝의 단추나 링크">
              <div className="w-full min-w-0">
                <Tabs
                  id={`tabs-action-${mode}`}
                  label="최근 완료와 주의"
                  active="done"
                  onChange={() => {}}
                  action={
                    <Button variant="quiet" size="sm">
                      모두 보기
                    </Button>
                  }
                  items={[
                    { key: 'done', label: '최근 완료' },
                    { key: 'watch', label: '주의', count: 2 },
                  ]}
                />
              </div>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Spotlight" title="강조 상자" note="지금 사람이 처리할 것을 가장 먼저 보이는 색을 뒤집은 상자. 화면에 하나만 둔다.">
        {(mode) => (
          <Spotlight id={`spotlight-${mode}`} title="처리할 사항 5건">
            <SpotlightRow kind="결정" title="첫 화면에 어떤 정보를 먼저 보여 줄까요?" href="/guide" onNavigate={stay} />
            <SpotlightRow kind="리뷰" title="제목이 길면 한 줄에서 줄이고 전체 제목은 올렸을 때와 누른 뒤의 화면에서 읽는다" href="/guide" onNavigate={stay} />
            <SpotlightRow kind="변경" title="작업 결과 작성 기준" href="/guide" onNavigate={stay} />
            <SpotlightMore href="/guide" onNavigate={stay}>
              내 결정함에서 2건 더 보기
            </SpotlightMore>
          </Spotlight>
        )}
      </Specimen>

      <Specimen name="Brief" title="요약 목록" note="상자 없이 제목과 짧은 줄만 두는 요약 화면의 묶음. 한 줄이나 두 줄이며 줄 전체가 링크다.">
        {(mode) => (
          <>
            <Brief id={`brief-${mode}`} title="AI 작업" note="전체 3건">
              <BriefRows line>
                <BriefRow title="GitHub 연동" end="2시간 전" state={{ tone: 'turn', name: '확인 필요', detail: '남음: 변경 내용 비교 화면', source: 'Codex' }} href="/guide" onNavigate={stay} />
                <BriefRow title="제목이 길면 한 줄에서 줄이고 전체 제목은 올렸을 때와 누른 뒤의 화면에서 읽는다" end="3분 전" state={{ tone: 'ok', name: '작업 중', detail: '다음: 설치 명령 구현', source: 'Claude Code' }} href="/guide" onNavigate={stay} />
                <BriefRow title="알림 보내기" end="12분 전" state={{ tone: 'line', name: '입력 대기', detail: '진행 상황 기록 없음', source: 'Antigravity' }} href="/guide" onNavigate={stay} />
                <BriefRow title="Wiki 문서 등록" end="5시간 전" state={{ tone: 'neutral', name: '종료', detail: '남은 작업 없음', source: 'Codex' }} href="/guide" onNavigate={stay} />
              </BriefRows>
            </Brief>
            <BriefRows>
              <BriefRow title="프로젝트 규칙과 결정 저장" end="12월 27일" href="/guide" onNavigate={stay} />
              <BriefRow title="모바일 화면 개선" end="2일 지연, 보류 중" href="/guide" onNavigate={stay} />
            </BriefRows>
          </>
        )}
      </Specimen>

      <Specimen name="Ratio" title="비율 막대" note="전체를 이루는 몇 가지의 비율을 막대 하나로 보이고 아래에 건수를 적는다. 이름을 누르면 그 목록으로 간다.">
        {() => (
          <>
            <Ratio label="업무 65건 가운데 완료 49건, 리뷰 1건, 진행 2건, 할 일 13건" parts={ratioOf(49, 1, 2, 13)} onNavigate={stay} />
            <Ratio label="업무 3건 가운데 완료 0건, 리뷰 0건, 진행 1건, 할 일 2건" parts={ratioOf(0, 0, 1, 2)} onNavigate={stay} />
          </>
        )}
      </Specimen>

      <Specimen name="Tag" title="칩" note="누를 수 없는 짧은 표시. 색은 뜻이 있을 때만 쓴다.">
        {() => (
          <Line label="보통, 사람 차례, 통과, 멈춤, 선">
            <Tag>문서</Tag>
            <Tag tone="turn">승인 대기</Tag>
            <Tag tone="ok">통과</Tag>
            <Tag tone="stop">멈춤</Tag>
            <Tag tone="line">보관됨</Tag>
          </Line>
        )}
      </Specimen>

      <Specimen name="Count" title="개수" note="목록의 개수. 사람이 확인할 것의 개수는 주황이다. 가라앉은 바탕 위에서는 옅은 바탕을 깐다. 켜진 것의 수는 색을 뒤집은 원에 적는다.">
        {() => (
          <Line label="보통, 사람 차례, 가라앉은 바탕 위, 켜진 것의 수">
            <span className="flex items-center gap-1.5 text-sm text-text">
              할 일 <Count value={12} />
            </span>
            <span className="flex items-center gap-1.5 text-sm text-text">
              내 결정함 <Count value={3} turn />
            </span>
            <span className="flex items-center gap-1.5 text-sm text-text">
              위쪽 줄 <Count value={3} pill />
            </span>
            <span className="flex items-center gap-1.5 text-sm text-text">
              켜진 필터 <Count value={2} on />
            </span>
          </Line>
        )}
      </Specimen>

      <Specimen name="Avatar" title="아바타" note="사람은 원, AI 팀원은 둥근 사각형. 색으로 구분하지 않는다. 이름과 함께 쓸 때는 AI 표시를 붙인다.">
        {() => (
          <>
            <Line label="사람, AI 팀원, 정해지지 않음">
              <Avatar name="재현" />
              <Avatar name="Claude" kind="ai" />
              <Avatar name={null} />
              <Avatar name="재현" size="md" />
              <Avatar name="Claude" kind="ai" size="md" />
              <Avatar name="재현" size="md" me />
            </Line>
            <Line label="이름과 함께">
              <Who name="JaeHyun Kim" none="책임자 없음" />
              <Who name="Claude" kind="ai" none="책임자 없음" />
              <Who name={null} none="책임자 없음" />
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="StatusDot" title="상태 점" note="업무 상태. 리뷰 중은 사람이 볼 차례이므로 주황이다. 점 옆에 이름을 함께 적는다.">
        {() => (
          <Line label="할 일, 진행 중, 리뷰 중, 완료, 취소">
            {STATUS_NAMES.map(([status, label]) => (
              <span key={status} className="flex items-center gap-1.5 text-sm text-text">
                <StatusDot status={status} />
                {label}
              </span>
            ))}
          </Line>
        )}
      </Specimen>

      <Specimen name="PriorityDot" title="우선순위 점" note="긴급은 빨강, 높음은 검정, 낮음은 회색. 보통은 점이 없다.">
        {() => (
          <Line label="긴급, 높음, 보통, 낮음">
            {(
              [
                ['urgent', '긴급'],
                ['high', '높음'],
                ['normal', '보통'],
                ['low', '낮음'],
              ] as const
            ).map(([priority, label]) => (
              <span key={priority} className="flex items-center gap-1.5 text-sm text-text">
                <PriorityDot priority={priority} label={`우선순위 ${label}`} />
                {label}
              </span>
            ))}
          </Line>
        )}
      </Specimen>

      <Specimen name="Card" title="카드" note="목록 안의 한 건. 누를 수 있는 카드는 올리면 떠오른다.">
        {() => (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Card lift>
              <div className="flex flex-col gap-2">
                <p className="flex items-center gap-1.5 text-base font-medium text-text">
                  <PriorityDot priority="urgent" label="우선순위 긴급" />
                  디자인 가이드 생성
                </p>
                <div className="flex items-center gap-2">
                  <Tag tone="turn">리뷰 중</Tag>
                  <span className="ml-auto">
                    <Avatar name="Claude" kind="ai" />
                  </span>
                </div>
              </div>
            </Card>
            <Card>
              <p className="text-base text-text">누를 수 없는 카드</p>
            </Card>
          </div>
        )}
      </Specimen>

      <Specimen name="Panel" title="패널" note="화면 안의 한 묶음. 제목과 오른쪽의 짧은 설명, 그 아래 내용.">
        {(mode) => (
          <Panel id={`panel-${mode}`} title="구성원" note="3명">
            <p className="text-base text-text-2">패널의 내용이 여기에 온다.</p>
          </Panel>
        )}
      </Specimen>

      <Specimen name="Note" title="알림 줄" note="상태를 알리는 한 줄. 주황은 사람의 확인을 기다릴 때만 쓴다. 빈 목록에는 무엇을 하면 채워지는지 적는다.">
        {() => (
          <div className="flex flex-col gap-2">
            <Note>보관한 프로젝트는 읽기만 할 수 있습니다</Note>
            <Note tone="turn" action={<Button size="xs">보기</Button>}>
              확인을 기다리는 수정 요청이 2건 있습니다
            </Note>
            <Note tone="ok">리뷰를 통과했습니다</Note>
            <Note tone="stop">선행 업무가 끝나지 않아 시작할 수 없습니다</Note>
            <EmptyNote action={<Button variant="primary">업무 등록</Button>}>아직 업무가 없습니다. 첫 업무를 등록하면 여기에 보입니다.</EmptyNote>
          </div>
        )}
      </Specimen>

      <Specimen name="Dialog" title="대화상자" note="되돌리기 어려운 동작을 묻거나 짧은 입력을 받는다. 주 동작을 오른쪽 끝에 둔다.">
        {() => (
          <Line label="눌러서 열기">
            <DialogDemo />
          </Line>
        )}
      </Specimen>

      <Specimen name="Sheet" title="아래에서 올라오는 창" note="좁은 화면에서 고를 것과 단추를 엄지가 닿는 아래쪽에 둔다. Esc, 닫기 단추, 창 바깥을 누르면 닫히고 연 단추로 포커스가 돌아간다.">
        {() => (
          <Line label="눌러서 열기">
            <SheetDemo />
          </Line>
        )}
      </Specimen>

      <Specimen name="Menu" title="메뉴" note="단추 아래에 뜨는 목록. 고른 것에는 표시가 붙는다.">
        {(mode) => (
          <Line label="눌러서 열기">
            <MenuDemo id={`menu-${mode}`} />
          </Line>
        )}
      </Specimen>

      <Specimen name="Toast" title="잠깐 뜨는 알림" note="방금 한 일의 결과를 화면 아래에 잠깐 알린다.">
        {() => (
          <Line label="눌러서 띄우기">
            <ToastDemo />
          </Line>
        )}
      </Specimen>

      <Specimen name="PageHead" title="화면 제목 줄" note="모든 화면이 같은 자리에 두는 줄: 큰 제목, 보기 전환, 오른쪽 끝의 주요 동작.">
        {() => (
          <>
            <PageHead title="업무" actions={<Button variant="primary">업무 등록</Button>}>
              <Tag>48건</Tag>
            </PageHead>
            <Line label="좁은 화면의 업무 상세: 제목 아래의 값 한 줄">
              <div className="flex w-full flex-col gap-2">
                <PageHead title="결제 화면의 오류 문구 고치기" />
                <PageFacts>
                  <Tag tone="turn">리뷰 중</Tag>
                  <span>코드 리뷰 4/7</span>
                  <Who name="앨리스" none="미배정" />
                  <span>오늘 마감</span>
                  <PriorityLabel priority="high">높음</PriorityLabel>
                </PageFacts>
              </div>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="ActionBar" title="아래에 붙는 동작 줄" note="좁은 화면에서 지금 할 일을 화면 아래에 붙여 둔다. 주 동작이 오른쪽 끝에 오고, 덜 쓰는 것은 왼쪽 끝의 단추로 연다.">
        {() => (
          <>
            <Line label="판단 단계: 통과와 되돌리기">
              <div className="w-full">
                <ActionBar
                  embedded
                  label="이 단계에서 할 일"
                  lead={
                    <IconButton label="세부 정보와 다른 동작">
                      <Ellipsis className="size-4" aria-hidden="true" />
                    </IconButton>
                  }
                >
                  <Button variant="turn">통과: 문서화</Button>
                  <Button>수정 요청</Button>
                </ActionBar>
              </div>
            </Line>
            <Line label="할 수 있는 동작이 없을 때">
              <div className="w-full">
                <ActionBar embedded label="이 단계에서 할 일">
                  <Button>
                    <Ellipsis className="size-4 flex-none" aria-hidden="true" />
                    세부 정보
                  </Button>
                </ActionBar>
              </div>
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="Brand" title="로고" note="로고 그림과 제품 이름. 위쪽 줄에서는 첫 화면으로 가는 링크다.">
        {() => (
          <Line label="이름과 함께, 그림만, 큰 그림">
            <Brand />
            <BrandMark />
            <BrandMark size="lg" />
          </Line>
        )}
      </Specimen>

      <Specimen name="Code" title="코드" note="그대로 옮겨 적어야 하는 값. 번역하지 않는다.">
        {() => (
          <Line label="계정 코드">
            <Code>b3fd3012-8d98-453e-9640-b62b9236f915</Code>
          </Line>
        )}
      </Specimen>

      <Specimen name="Rows" title="줄 목록" note="앞의 표시, 제목과 설명, 오른쪽 끝의 표시나 단추. 줄 전체가 링크이면 단추를 넣지 않는다.">
        {(mode) => (
          <Panel id={`rows-${mode}`} title="참여 중인 프로젝트" note="2개" flush>
            <Rows>
              <Row href="/guide" onNavigate={(event) => event.preventDefault()} lead={<Glyph name="만두 개발" />} title="만두 개발" sub="팀원">
                <Tag tone="line">보관됨</Tag>
              </Row>
              <Row lead={<Glyph name="주문 서비스" ghost />} title="주문 서비스" sub="JaeHyun Kim 님이 팀원으로 초대, 12월 30일까지">
                <Button>거절</Button>
                <Button variant="turn">수락</Button>
              </Row>
              <Row lead={<Clock className="size-4" aria-hidden="true" />} title="밥 시험" sub="팀원으로 초대, 12월 30일까지">
                <Button variant="quiet">초대 취소</Button>
              </Row>
              <Row wrap href="/guide" onNavigate={(event) => event.preventDefault()} title="제목이 문장인 줄은 자르지 않고 줄을 바꿔 끝까지 보인다. 서버 재연결 주기를 며칠로 할까요?" sub="AI 권장: 180일" />
            </Rows>
          </Panel>
        )}
      </Specimen>

      <Specimen name="Table" title="표" note="칸마다 뜻이 같은 값을 줄지어 본다. 좁은 화면에서는 옆으로 민다.">
        {(mode) => (
          <Panel id={`table-${mode}`} title="구성원" note="2명" flush>
            <Table
              columns={[
                { key: 'name', label: '이름' },
                { key: 'role', label: '역할' },
                { key: 'manage', label: '관리', hidden: true, end: true },
              ]}
            >
              <TableRow>
                <TableCell>
                  <Who name="JaeHyun Kim" none="" />
                  <Tag tone="line">나</Tag>
                </TableCell>
                <TableCell>
                  <Tag>소유자</Tag>
                </TableCell>
                <TableCell end />
              </TableRow>
              <TableRow>
                <TableCell>
                  <Who name="Claude" kind="ai" none="" />
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1 py-1">
                    <Tag>AI 팀원</Tag>
                    <Text tone="faint" size="xs">
                      책임지는 사람 JaeHyun Kim
                    </Text>
                  </div>
                </TableCell>
                <TableCell end>
                  <Button variant="quiet">제외</Button>
                </TableCell>
              </TableRow>
            </Table>
          </Panel>
        )}
      </Specimen>

      <Specimen name="Popover" title="작은 창" note="아이콘 단추 아래에 뜬다. 바깥을 누르거나 Esc를 누르면 닫힌다.">
        {() => (
          <Line label="눌러서 열기">
            <Popover label="알림" icon={<Bell className="size-4" aria-hidden="true" />}>
              <p className="px-4 py-5">새 알림이 없습니다</p>
            </Popover>
          </Line>
        )}
      </Specimen>

      <Specimen name="Page" title="화면 틀" note="화면의 폭과 바깥 여백, 묶음 사이의 간격. 로그인처럼 앱 틀이 없는 화면은 가운데에 하나만 둔다.">
        {(mode) => (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg shadow-line">
              <Page form>
                <PageHead title="프로젝트" />
                <Panel id={`page-${mode}`} title="묶음 하나">
                  <p>묶음 사이에는 같은 간격이 놓인다.</p>
                </Panel>
              </Page>
            </div>
            <div className="overflow-hidden rounded-lg shadow-line">
              <CenterPage embedded brand={<Brand />} title="팀의 일을 한곳에서" lede="조직 계정으로 로그인합니다." note="비밀번호는 Mandu에 저장되지 않습니다.">
                <Button variant="primary" size="lg">
                  조직 계정으로 로그인
                </Button>
              </CenterPage>
            </div>
          </div>
        )}
      </Specimen>

      <Specimen name="NavTree" title="왼쪽 메뉴" note="참여 중인 프로젝트와 프로젝트마다의 메뉴. 중간 폭에서는 그림만, 좁은 화면에서는 지금 프로젝트의 메뉴만 한 줄로 보인다.">
        {() => (
          <div className="rounded-lg bg-sunken p-2">
            <NavTree
              title="프로젝트"
              all={{ href: '/guide', label: '모든 프로젝트', icon: <List className="size-4" aria-hidden="true" /> }}
              onNavigate={(event) => event.preventDefault()}
              projects={[
                {
                  id: 'a',
                  name: '만두 개발',
                  open: true,
                  items: [
                    { key: 'tasks', href: '/guide?nav=tasks', label: '업무', icon: <SquareKanban className="size-4 flex-none" aria-hidden="true" />, current: true },
                    { key: 'wiki', href: '/guide?nav=wiki', label: 'Wiki', icon: <BookOpen className="size-4 flex-none" aria-hidden="true" />, current: false },
                  ],
                },
                { id: 'b', name: '주문 서비스', open: false, items: [{ key: 'tasks', href: '/guide?nav=b', label: '업무', icon: <SquareKanban className="size-4 flex-none" aria-hidden="true" />, current: false }] },
              ]}
            />
          </div>
        )}
      </Specimen>

      <Specimen name="AppFrame" title="앱 틀" note="로그인한 뒤 모든 화면이 쓰는 틀. 위쪽 줄, 왼쪽 메뉴, 내용. 좁은 화면에서는 메뉴가 위쪽 줄 아래로 올라간다.">
        {(mode) => (
          <div className="h-side overflow-hidden rounded-lg shadow-line">
            <AppFrame
              embedded
              skip="본문으로 건너뛰기"
              brand={<Brand compact />}
              search={<FrameSearch href="/guide" onClick={(event) => event.preventDefault()} current={false} label="검색" icon={<Search className="size-4 flex-none" aria-hidden="true" />} />}
              mineLabel={`내 것 ${mode}`}
              mine={
                <>
                  <FrameLink href="/guide" onClick={(event) => event.preventDefault()} current label="내 결정함" count={3} countLabel="내 결정함, 3건" icon={<Inbox className="size-4 flex-none" aria-hidden="true" />} />
                  <FrameLink href="/guide" onClick={(event) => event.preventDefault()} current={false} label="JaeHyun Kim" title="내 설정" trailing={<Avatar name="JaeHyun Kim" size="md" me />} />
                </>
              }
              navLabel={`프로젝트 ${mode}`}
              nav={<p className="px-2 py-1">메뉴 자리</p>}
            >
              <p className="p-6">내용 자리</p>
            </AppFrame>
          </div>
        )}
      </Specimen>
    </>
  );
}
