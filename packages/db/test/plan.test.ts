import { describe, expect, it } from 'vitest';
import { planMigrations } from '../src/plan.js';

const file = (name: string, checksum = `sum-${name}`) => ({ name, checksum });

describe('planMigrations', () => {
  it('처음에는 모든 파일을 이름 순서대로 적용한다', () => {
    const files = [file('002_tasks.sql'), file('001_projects.sql')];
    expect(planMigrations(files, new Map())).toEqual(['001_projects.sql', '002_tasks.sql']);
  });

  it('이미 적용한 파일은 건너뛰고 새 파일만 적용한다', () => {
    const files = [file('001_projects.sql'), file('002_tasks.sql')];
    const applied = new Map([['001_projects.sql', 'sum-001_projects.sql']]);
    expect(planMigrations(files, applied)).toEqual(['002_tasks.sql']);
  });

  it('모두 적용했으면 할 일이 없다', () => {
    const files = [file('001_projects.sql')];
    expect(planMigrations(files, new Map([['001_projects.sql', 'sum-001_projects.sql']]))).toEqual([]);
  });

  it('적용한 뒤 내용이 바뀐 파일이 있으면 멈춘다', () => {
    const files = [file('001_projects.sql', 'edited')];
    const applied = new Map([['001_projects.sql', 'original']]);
    expect(() => planMigrations(files, applied)).toThrow(/001_projects\.sql changed/);
  });

  it('앞 번호가 빠진 채 뒤 번호만 적용돼 있으면 멈춘다', () => {
    const files = [file('001_projects.sql'), file('002_tasks.sql')];
    const applied = new Map([['002_tasks.sql', 'sum-002_tasks.sql']]);
    expect(() => planMigrations(files, applied)).toThrow(/002_tasks\.sql is already applied/);
  });

  it('DB에 적용된 파일이 빌드에 없으면 멈춘다', () => {
    const applied = new Map([['001_projects.sql', 'sum-001_projects.sql'], ['002_tasks.sql', 'x']]);
    expect(() => planMigrations([file('001_projects.sql')], applied)).toThrow(/002_tasks\.sql is missing/);
  });

  it('이름 규칙에 맞지 않는 파일이 섞여 있으면 멈춘다', () => {
    expect(() => planMigrations([file('1_projects.sql')], new Map())).toThrow(/1_projects\.sql/);
    expect(() => planMigrations([file('001_projects.sql'), file('001_other.sql')], new Map())).toThrow(/001/);
  });
});
