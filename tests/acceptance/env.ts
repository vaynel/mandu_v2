import { readFileSync } from 'node:fs';

/* 시험 환경의 접속 정보. infra/compose/test.env 한 곳에서만 읽는다. */

function readEnvFile(): Record<string, string> {
  const text = readFileSync(new URL('../../infra/compose/test.env', import.meta.url), 'utf8');
  const values: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) values[match[1]] = match[2];
  }
  return values;
}

function required(values: Record<string, string>, key: string): string {
  const value = process.env[key] ?? values[key];
  if (value === undefined || value === '') throw new Error(`시험 환경 값이 없음: ${key}`);
  return value;
}

const values = readEnvFile();
const database = { host: '127.0.0.1', port: Number(required(values, 'MANDU_TEST_DB_PORT')), database: 'mandu' };

/** 테이블을 소유한 마이그레이션 계정. 시험 자료를 넣을 때만 쓴다. */
export const migratorDb = { ...database, user: 'mandu_migrator', password: required(values, 'MANDU_MIGRATOR_PASSWORD') };

/** API가 쓰는 앱 계정. 행 보안이 적용된다. */
export const appDb = { ...database, user: 'mandu_app', password: required(values, 'MANDU_APP_PASSWORD') };
