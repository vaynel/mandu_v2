import { ChevronDown, Ellipsis, Hourglass, ListTree, MessageSquare, Pause, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { Who } from '../ui/Avatar.js';
import { Board, BoardColumn, BoardLegend, BoardStack, BoardSwitch } from '../ui/Board.js';
import { Button } from '../ui/Button.js';
import { Count } from '../ui/Count.js';
import { DueDate } from '../ui/DueDate.js';
import { FilterBar, FilterGroup, FilterNote, FilterSearch, FilterSelect, FilterToggle } from '../ui/Filter.js';
import { IconButton } from '../ui/IconButton.js';
import { Menu, MenuItem } from '../ui/Menu.js';
import { MonthDay, MonthGrid, MonthItem, MonthNav } from '../ui/MonthGrid.js';
import { PriorityDot, PriorityLabel } from '../ui/PriorityDot.js';
import { Row, Rows } from '../ui/Rows.js';
import { type Status, StatusDot } from '../ui/StatusDot.js';
import { Table, TableCell, TableGroup, TableRow } from '../ui/Table.js';
import { Tag } from '../ui/Tag.js';
import { TaskCard, TaskCardChip, TaskCardInfo, TaskCardSub, TaskCardSubs } from '../ui/TaskCard.js';
import { TextLink } from '../ui/TextLink.js';
import { Line, Specimen } from './Elements.js';

/* 업무 화면(칸반, 목록, 달력)에만 쓰는 요소의 견본. Elements.tsx의 Specimen과 Line을 쓴다. */

const iconClass = 'size-3 flex-none';

function CardMenuDemo({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <IconButton small label="디자인 가이드 생성 상태 바꾸기" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((now) => !now)}>
        <Ellipsis className="size-4" aria-hidden="true" />
      </IconButton>
      {open ? (
        <Menu id={id} label="디자인 가이드 생성 상태 바꾸기" align="end" onClose={() => setOpen(false)}>
          <MenuItem onSelect={() => setOpen(false)}>
            <StatusDot status="review" />
            다음 단계: 리뷰
          </MenuItem>
          <MenuItem onSelect={() => setOpen(false)}>
            <StatusDot status="todo" />
            시작 취소
          </MenuItem>
        </Menu>
      ) : null}
    </div>
  );
}

function CardDemo({ id }: { id: string }) {
  const [subs, setSubs] = useState(true);
  return (
    <TaskCard taskId={id} title="디자인 가이드 생성" href="#" mark={<PriorityDot priority="urgent" label="우선순위 긴급" />} menu={<CardMenuDemo id={`${id}-menu`} />} draggable>
      <TaskCardInfo
        period={
          <DueDate icon tone="late">
            3일 지연
          </DueDate>
        }
        owner="Claude"
        ownerKind="ai"
        ownerLabel="Claude(AI)"
      >
        <TaskCardChip icon={<ListTree className={iconClass} aria-hidden="true" />} label="하위 업무" expanded={subs} onToggle={() => setSubs((now) => !now)}>
          1/2
        </TaskCardChip>
        <TaskCardChip tone="stop" icon={<Pause className={iconClass} aria-hidden="true" />} label="보류 중" />
        <TaskCardChip tone="turn" icon={<MessageSquare className={iconClass} aria-hidden="true" />} label="수정 요청 2건">
          2
        </TaskCardChip>
        <TaskCardChip icon={<Hourglass className={iconClass} aria-hidden="true" />} label="선행 업무 1건 대기">
          1
        </TaskCardChip>
        <TaskCardChip icon={<ShieldCheck className={iconClass} aria-hidden="true" />} label="리뷰 필수" />
      </TaskCardInfo>
      {subs ? (
        <TaskCardSubs>
          <TaskCardSub lead={<StatusDot status="done" />} title="색을 열여덟 가지로 줄이기" href="#" note="완료, Claude" />
          <TaskCardSub lead={<StatusDot status="active" />} title="옛 화면을 요소로 옮기기" href="#" note="진행 중" />
        </TaskCardSubs>
      ) : null}
    </TaskCard>
  );
}

function SearchDemo() {
  const [text, setText] = useState('');
  const [on, setOn] = useState(true);
  return (
    <div className="flex flex-col gap-1" role="search">
      <FilterSearch label="업무 검색" placeholder="제목으로 검색" value={text} onChange={(event) => setText(event.target.value)} />
      <FilterBar>
        <FilterSelect label="마감" shown="전체" active={false} value="" onChange={() => undefined}>
          <option value="">전체</option>
        </FilterSelect>
        <FilterGroup label="상태">
          <FilterToggle pressed={on} onClick={() => setOn((now) => !now)}>
            <StatusDot status="review" />
            리뷰 중
          </FilterToggle>
          <FilterToggle pressed={false}>
            <StatusDot status="done" />
            완료
          </FilterToggle>
        </FilterGroup>
      </FilterBar>
      <div className="flex items-center gap-2">
        <Button variant="quiet" size="xs">
          <X className={iconClass} aria-hidden="true" />
          필터 지우기
        </Button>
        <FilterNote>49건 중 12건</FilterNote>
      </div>
    </div>
  );
}

const SWITCH: Array<{ status: Status; title: string; count: number }> = [
  { status: 'todo', title: '할 일', count: 9 },
  { status: 'active', title: '진행 중', count: 1 },
  { status: 'review', title: '리뷰 중', count: 0 },
  { status: 'done', title: '완료', count: 4 },
];

/** 좁은 화면의 칸반: 상태를 고르면 그 상태의 카드만 아래에 쌓인다. */
function SwitchDemo({ id }: { id: string }) {
  const [active, setActive] = useState<Status>('active');
  const count = SWITCH.find((item) => item.status === active)!.count;
  return (
    <div className="flex w-full flex-col gap-3">
      <BoardSwitch id={id} label="볼 상태" active={active} onChange={setActive} items={SWITCH.map((item) => ({ ...item, name: `${item.title}, ${item.count}건` }))} />
      <BoardStack id={id} status={active} count={active === 'active' ? 1 : 0} empty={count === 0 ? '리뷰 중 업무가 없습니다' : '견본에는 진행 중의 카드만 있습니다'}>
        <TaskCard taskId={`${id}-a`} title="상태를 고르는 줄 만들기" href="#">
          <TaskCardInfo period={<DueDate icon>기간 없음</DueDate>} owner="앨리스" ownerLabel="앨리스" />
        </TaskCard>
      </BoardStack>
    </div>
  );
}

export function ElementsBoard() {
  return (
    <>
      <Specimen name="Board" title="칸반" note="상태마다 열 하나. 넓은 화면에서는 열이 화면 높이를 넘지 않는다. 좁은 화면의 업무 화면은 열을 옆으로 미는 대신 상태를 고르는 줄에서 하나를 골라 그 카드만 세로로 본다. 위에는 검색과 필터, 카드의 표식을 알리는 범례를 둔다.">
        {(mode) => (
          <>
            <Line label="검색과 필터, 거른 결과">
              <div className="w-full">
                <SearchDemo />
              </div>
            </Line>
            <BoardLegend label="제목 앞 원의 색은 우선순위">
              <PriorityLabel priority="urgent">긴급</PriorityLabel>
              <PriorityLabel priority="high">높음</PriorityLabel>
              <PriorityLabel priority="low">낮음</PriorityLabel>
            </BoardLegend>
            <Board>
              <BoardColumn id={`board-${mode}-review`} status="review" title="리뷰 중" count={1} empty="이 열에 업무가 없습니다">
                <TaskCard taskId={`board-${mode}-a`} title="칸반 화면을 요소로 옮기기" href="#">
                  <TaskCardInfo period={<DueDate icon>기간 없음</DueDate>} owner={null} ownerLabel="미배정" />
                </TaskCard>
              </BoardColumn>
              <BoardColumn id={`board-${mode}-done`} status="done" title="완료" count={0} over empty="이 열에 업무가 없습니다" footer={<Button variant="quiet" size="xs">이전 완료 3건 보기</Button>}>
                {null}
              </BoardColumn>
            </Board>
            <Line label="좁은 화면: 상태를 고르는 줄과 고른 상태의 카드">
              <SwitchDemo id={`switch-${mode}`} />
            </Line>
          </>
        )}
      </Specimen>

      <Specimen name="TaskCard" title="업무 카드" note="칸반의 업무 한 건. 제목이 카드 전체를 덮는 링크다. 제목, 단계 줄, 정보 줄의 순서이고 정보 줄은 기간, 표식, 담당자의 순서다.">
        {(mode) => (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <CardDemo id={`card-${mode}`} />
            <TaskCard taskId={`card-${mode}-long`} title="제목이 아주 길어서 두 줄을 넘어가는 업무는 카드에서 두 줄까지만 보이고 나머지는 줄임표로 잘린다" href="#">
              <TaskCardInfo
                period={
                  <DueDate icon tone="strong">
                    12/20 ~ 12/27
                  </DueDate>
                }
                owner="김하늘"
                ownerLabel="김하늘"
              />
            </TaskCard>
          </div>
        )}
      </Specimen>

      <Specimen name="DueDate" title="마감 표시" note="마감이나 기간을 적는 글. 지난 마감은 멈춤의 색으로 알린다. 아래의 표는 목록 보기에서 쓰는 모양이다.">
        {() => (
          <>
            <Line label="보통, 눈에 띄어야 하는 날짜, 지연, 달력 그림과 함께">
              <span className="flex flex-wrap items-center gap-4 text-sm text-text-2">
                <DueDate>2026. 12. 27.</DueDate>
                <DueDate tone="strong">오늘 마감</DueDate>
                <DueDate tone="late" title="2026. 12. 20.">
                  3일 지연
                </DueDate>
                <DueDate icon tone="strong">
                  ~ 12/27
                </DueDate>
              </span>
            </Line>
            <Table
              framed
              columns={[
                { key: 'task', label: '업무' },
                { key: 'owner', label: '담당' },
                { key: 'priority', label: '우선순위' },
                { key: 'due', label: '마감' },
              ]}
            >
              <TableGroup span={4}>
                <StatusDot status="active" />
                진행 중
                <Count value={1} />
              </TableGroup>
              <TableRow>
                <TableCell main>
                  <IconButton small label="디자인 가이드 생성의 하위 업무 접기" aria-expanded>
                    <ChevronDown className="size-4" aria-hidden="true" />
                  </IconButton>
                  <TextLink quiet area href="#">
                    디자인 가이드 생성
                  </TextLink>
                  <Tag>하위 업무 0/1</Tag>
                </TableCell>
                <TableCell>
                  <Who name="Claude" kind="ai" none="미배정" />
                </TableCell>
                <TableCell>
                  <PriorityLabel priority="urgent">긴급</PriorityLabel>
                </TableCell>
                <TableCell>
                  <DueDate tone="late">3일 지연</DueDate>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell main>
                  <span className="flex h-ctl-sm w-12 flex-none items-center justify-end pr-1">
                    <StatusDot status="todo" />
                  </span>
                  <TextLink quiet area href="#">
                    옛 화면 옮기기
                  </TextLink>
                  <Tag tone="line">할 일</Tag>
                </TableCell>
                <TableCell>
                  <Who name={null} none="미배정" />
                </TableCell>
                <TableCell>
                  <PriorityLabel priority="normal">보통</PriorityLabel>
                </TableCell>
                <TableCell>
                  <DueDate>마감 미정</DueDate>
                </TableCell>
              </TableRow>
            </Table>
          </>
        )}
      </Specimen>

      <Specimen name="MonthGrid" title="달력" note="한 달을 주마다 한 줄로 보인다. 오늘은 색을 뒤집고 앞뒤 달의 날은 바탕을 낮춘다. 업무는 상태 점과 제목 두 줄까지로 보인다.">
        {() => (
          <>
            <MonthNav title="2026년 12월">
              <IconButton label="이전 달">
                <ChevronDown className="size-4 rotate-90" aria-hidden="true" />
              </IconButton>
              <IconButton label="다음 달">
                <ChevronDown className="size-4 -rotate-90" aria-hidden="true" />
              </IconButton>
              <Button disabled>이번 달</Button>
            </MonthNav>
            <MonthGrid label="2026년 12월" weekdays={['일', '월', '화', '수', '목', '금', '토']}>
              <MonthDay label="11월 29일 일요일" day={29} out />
              <MonthDay label="11월 30일 월요일" day={30} out>
                <MonthItem status="done" href="#">
                  끝난 업무
                </MonthItem>
              </MonthDay>
              <MonthDay label="12월 1일 화요일" day={1}>
                <MonthItem status="active" late lateLabel="지연" href="#">
                  마감이 지난 업무
                </MonthItem>
              </MonthDay>
              <MonthDay label="12월 2일 수요일" day={2} today>
                <MonthItem status="review" href="#" draggable>
                  리뷰를 기다리는 업무
                </MonthItem>
              </MonthDay>
              <MonthDay label="12월 3일 목요일" day={3} over />
              <MonthDay label="12월 4일 금요일" day={4}>
                <MonthItem status="todo" href="#">
                  할 일
                </MonthItem>
              </MonthDay>
              <MonthDay label="12월 5일 토요일" day={5} />
            </MonthGrid>
            <Line label="마감이 없는 업무의 목록: 낮은 줄(dense)">
              <div className="w-full rounded-xl bg-surface shadow-card">
                <Rows>
                  <Row dense title="마감을 정하지 않은 업무" href="#" />
                  <Row dense title="또 하나의 업무" href="#" />
                </Rows>
              </div>
            </Line>
          </>
        )}
      </Specimen>
    </>
  );
}
