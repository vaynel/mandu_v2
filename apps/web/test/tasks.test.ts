import { describe, expect, it } from 'vitest';
import { daysLate, moves, todayIn } from '../src/tasks/rules.js';

describe('moves', () => {
  it('할 일에서는 시작만 할 수 있다', () => {
    expect(moves({ status: 'todo', reviewRequired: false })).toEqual(['active']);
  });

  it('진행 중인 일반 업무는 할 일, 리뷰 중, 완료로 갈 수 있다', () => {
    expect(moves({ status: 'active', reviewRequired: false })).toEqual(['todo', 'review', 'done']);
  });

  it('리뷰가 필수면 진행 중에서 바로 완료할 수 없다', () => {
    expect(moves({ status: 'active', reviewRequired: true })).toEqual(['todo', 'review']);
  });

  it('리뷰 중에서는 진행 중으로 돌리거나 완료한다', () => {
    expect(moves({ status: 'review', reviewRequired: true })).toEqual(['active', 'done']);
  });

  it('완료했거나 취소한 업무는 옮길 수 없다', () => {
    expect(moves({ status: 'done', reviewRequired: false })).toEqual([]);
    expect(moves({ status: 'canceled', reviewRequired: false })).toEqual([]);
  });
});

describe('마감 지연', () => {
  it('프로젝트 시간대의 오늘 날짜를 구한다', () => {
    // 한국은 UTC보다 9시간 빠르다.
    expect(todayIn('Asia/Seoul', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-24');
    expect(todayIn('UTC', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-23');
    expect(todayIn('Not/AZone', new Date('2026-12-23T16:30:00Z'))).toBe('2026-12-23');
  });

  it('마감일 다음 날부터 지연으로 센다', () => {
    expect(daysLate('2026-12-24', '2026-12-24')).toBe(0);
    expect(daysLate('2026-12-24', '2026-12-25')).toBe(1);
    expect(daysLate('2026-12-24', '2027-01-03')).toBe(10);
    expect(daysLate('2026-12-24', '2026-12-20')).toBe(0);
    expect(daysLate(null, '2026-12-25')).toBe(0);
  });
});
