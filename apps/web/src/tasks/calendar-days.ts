/* 달력의 날짜 계산. 날짜는 YYYY-MM-DD 문자열로만 다루고 계산은 UTC로 해서 브라우저 시간대의 영향을 받지 않게 한다. */

export interface CalendarDay {
  date: string;
  /** 보고 있는 달에 속하는 날인지. 앞뒤 달의 날은 흐리게 보인다. */
  inMonth: boolean;
}

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const DAY = 86_400_000;

/** 그 달(YYYY-MM)을 덮는 주들의 날짜. 일요일부터 시작한다. */
export function monthGrid(month: string): CalendarDay[] {
  const first = Date.parse(`${month}-01T00:00:00Z`);
  const start = first - new Date(first).getUTCDay() * DAY;
  const days: CalendarDay[] = [];
  for (let time = start; ; time += DAY) {
    const date = iso(time);
    const inMonth = date.startsWith(month);
    // 그 달이 끝난 뒤 한 주를 채우면 멈춘다.
    if (!inMonth && time > first && new Date(time).getUTCDay() === 0) break;
    days.push({ date, inMonth });
  }
  return days;
}

export function shiftMonth(month: string, by: number): string {
  const [year = 0, index = 1] = month.split('-').map(Number);
  const moved = new Date(Date.UTC(year, index - 1 + by, 1));
  return moved.toISOString().slice(0, 7);
}
