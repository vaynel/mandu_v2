import { describe, expect, it } from 'vitest';
import { monthGrid, shiftMonth } from '../src/tasks/calendar-days.js';

describe('monthGrid', () => {
  it('일요일부터 시작하는 주로 그 달을 덮는다', () => {
    const days = monthGrid('2026-12');
    expect(days).toHaveLength(35);
    expect(days[0]).toEqual({ date: '2026-11-29', inMonth: false });
    expect(days[2]).toEqual({ date: '2026-12-01', inMonth: true });
    expect(days[32]).toEqual({ date: '2026-12-31', inMonth: true });
    expect(days[34]).toEqual({ date: '2027-01-02', inMonth: false });
  });

  it('1일이 일요일이고 28일인 달은 4주, 6주에 걸치는 달은 6주다', () => {
    expect(monthGrid('2026-02')).toHaveLength(28);
    expect(monthGrid('2026-02')[0]).toEqual({ date: '2026-02-01', inMonth: true });
    expect(monthGrid('2026-08')).toHaveLength(42);
  });

  it('윤년의 2월 29일을 포함한다', () => {
    expect(monthGrid('2028-02').some((day) => day.date === '2028-02-29' && day.inMonth)).toBe(true);
  });
});

describe('shiftMonth', () => {
  it('해를 넘겨 앞뒤 달로 옮긴다', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', -12)).toBe('2025-12');
  });
});
