import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { onLinkClick } from '../lib/router.js';
import { Button } from '../ui/Button.js';
import { IconButton } from '../ui/IconButton.js';
import { MonthDay, MonthGrid, MonthItem, MonthNav } from '../ui/MonthGrid.js';
import { EmptyNote, Note } from '../ui/Note.js';
import { Panel } from '../ui/Panel.js';
import { Row, Rows } from '../ui/Rows.js';
import { monthGrid, shiftMonth } from './calendar-days.js';
import { daysLate, TASK_DRAG } from './rules.js';

/**
 * 마감일 기준 달력. 마감일이 없는 업무는 옆의 목록에 모은다.
 * 고칠 수 있는 업무는 다른 날짜로 끌어 마감일을 바꾼다. 끌지 않고 바꾸려면 업무를 열어 마감일을 고친다.
 */
export function Calendar({
  tasks,
  today,
  taskHref,
  busy,
  onMoveDue,
}: {
  tasks: TaskCard[];
  today: string;
  taskHref(task: TaskCard): string;
  busy: boolean;
  onMoveDue(task: TaskCard, due: string): void;
}) {
  const { t, lang } = useI18n();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [over, setOver] = useState<string | null>(null);
  const days = useMemo(() => monthGrid(month), [month]);
  const byDay = useMemo(() => {
    const map = new Map<string, TaskCard[]>();
    for (const task of tasks) {
      if (task.due === null || task.status === 'canceled') continue;
      map.set(task.due, [...(map.get(task.due) ?? []), task]);
    }
    return map;
  }, [tasks]);
  const unscheduled = tasks.filter((task) => task.due === null && task.status !== 'done' && task.status !== 'canceled');

  const locale = lang === 'ko' ? 'ko-KR' : 'en-US';
  const title = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const fullDate = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long', timeZone: 'UTC' });
  const movable = (task: TaskCard) => task.canEdit && task.status !== 'done' && task.status !== 'canceled';

  return (
    <div className="flex flex-col gap-3">
      <MonthNav title={title}>
        <IconButton label={t('calendar.prev')} onClick={() => setMonth(shiftMonth(month, -1))}>
          <ChevronLeft className="size-4" aria-hidden="true" />
        </IconButton>
        <IconButton label={t('calendar.next')} onClick={() => setMonth(shiftMonth(month, 1))}>
          <ChevronRight className="size-4" aria-hidden="true" />
        </IconButton>
        <Button onClick={() => setMonth(today.slice(0, 7))} disabled={month === today.slice(0, 7)}>
          {t('calendar.today')}
        </Button>
      </MonthNav>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <MonthGrid label={title} weekdays={days.slice(0, 7).map((day) => weekday.format(new Date(`${day.date}T00:00:00Z`)))}>
          {days.map((day) => (
            <MonthDay
              key={day.date}
              label={fullDate.format(new Date(`${day.date}T00:00:00Z`))}
              day={Number(day.date.slice(8))}
              out={!day.inMonth}
              today={day.date === today}
              over={over === day.date}
              onDragOver={(event) => {
                if (busy) return;
                event.preventDefault();
                setOver(day.date);
              }}
              onDragLeave={() => setOver((current) => (current === day.date ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                setOver(null);
                const task = tasks.find((item) => item.id === event.dataTransfer.getData(TASK_DRAG));
                if (task !== undefined && movable(task) && task.due !== day.date) onMoveDue(task, day.date);
              }}
            >
              {(byDay.get(day.date) ?? []).map((task) => (
                <MonthItem
                  key={task.id}
                  status={task.status}
                  late={task.status !== 'done' && daysLate(task.due, today) > 0}
                  lateLabel={t('filter.due.late')}
                  href={taskHref(task)}
                  onNavigate={onLinkClick}
                  draggable={movable(task)}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(TASK_DRAG, task.id);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                >
                  {task.title}
                </MonthItem>
              ))}
            </MonthDay>
          ))}
        </MonthGrid>
        <div className="flex flex-none flex-col gap-2 lg:w-side">
          <Panel id="cal-unscheduled" title={t('calendar.unscheduled')} note={unscheduled.length} flush>
            {unscheduled.length === 0 ? (
              <EmptyNote>{t('calendar.unscheduled.empty')}</EmptyNote>
            ) : (
              <Rows>
                {unscheduled.map((task) => (
                  <Row key={task.id} dense title={task.title} href={taskHref(task)} onNavigate={onLinkClick} />
                ))}
              </Rows>
            )}
          </Panel>
          <Note>{t('calendar.hint')}</Note>
        </div>
      </div>
    </div>
  );
}
