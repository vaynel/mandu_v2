import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { TaskCard } from '../lib/api.js';
import { useI18n } from '../lib/i18n.js';
import { onLinkClick } from '../lib/router.js';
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
    <>
      <div className="calnav">
        <h2 className="calnav__title" aria-live="polite">
          {title}
        </h2>
        <button className="btn btn--quiet" type="button" onClick={() => setMonth(shiftMonth(month, -1))} aria-label={t('calendar.prev')}>
          <ChevronLeft className="ic" aria-hidden="true" />
        </button>
        <button className="btn btn--quiet" type="button" onClick={() => setMonth(shiftMonth(month, 1))} aria-label={t('calendar.next')}>
          <ChevronRight className="ic" aria-hidden="true" />
        </button>
        <button className="btn" type="button" onClick={() => setMonth(today.slice(0, 7))} disabled={month === today.slice(0, 7)}>
          {t('calendar.today')}
        </button>
      </div>
      <div className="cal">
        <div className="cal__grid" role="grid" aria-label={title}>
          {days.slice(0, 7).map((day) => (
            <div className="cal__dow" key={day.date} role="columnheader">
              {weekday.format(new Date(`${day.date}T00:00:00Z`))}
            </div>
          ))}
          {days.map((day) => {
            const items = byDay.get(day.date) ?? [];
            return (
              <div
                key={day.date}
                role="gridcell"
                aria-label={fullDate.format(new Date(`${day.date}T00:00:00Z`))}
                className={`cal__day${day.inMonth ? '' : ' is-out'}${day.date === today ? ' is-today' : ''}${over === day.date ? ' is-over' : ''}`}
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
                <span className="cal__date">{Number(day.date.slice(8))}</span>
                {items.map((task) => {
                  const late = task.status !== 'done' && daysLate(task.due, today) > 0;
                  return (
                    <a
                      key={task.id}
                      className={`cal__item${task.status === 'done' ? ' is-done' : late ? ' is-late' : ''}`}
                      href={taskHref(task)}
                      onClick={onLinkClick}
                      draggable={movable(task)}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(TASK_DRAG, task.id);
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                    >
                      <span className="dot" aria-hidden="true" />
                      <span>{task.title}</span>
                    </a>
                  );
                })}
              </div>
            );
          })}
        </div>
        <section className="panel cal__side" aria-labelledby="cal-unscheduled">
          <header className="panel__head">
            <h2 id="cal-unscheduled">{t('calendar.unscheduled')}</h2>
            <span className="panel__note">{unscheduled.length}</span>
          </header>
          {unscheduled.length === 0 ? (
            <p className="cal__empty">{t('calendar.unscheduled.empty')}</p>
          ) : (
            <ul>
              {unscheduled.map((task) => (
                <li key={task.id}>
                  <a href={taskHref(task)} onClick={onLinkClick}>
                    {task.title}
                  </a>
                </li>
              ))}
            </ul>
          )}
          <p className="cal__legend">{t('calendar.hint')}</p>
        </section>
      </div>
    </>
  );
}
