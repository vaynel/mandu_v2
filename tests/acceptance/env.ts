import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
const database = { host: '127.0.0.1', port: Number(required(values, 'MANDU_TEST_DB_PORT')), database: process.env.MANDU_TEST_DB_NAME ?? 'mandu' };

/** 테이블을 소유한 마이그레이션 계정. 시험 자료를 넣을 때만 쓴다. */
export const migratorDb = { ...database, user: 'mandu_migrator', password: required(values, 'MANDU_MIGRATOR_PASSWORD') };

/** DB 슈퍼유저. 슈퍼유저로는 실행을 거절하는지 확인할 때만 쓴다. */
export const superuserDb = { ...database, user: 'postgres', password: required(values, 'POSTGRES_PASSWORD') };

/** API가 쓰는 앱 계정. 행 보안이 적용된다. */
export const appDb = { ...database, user: 'mandu_app', password: required(values, 'MANDU_APP_PASSWORD') };

const apiPort = Number(required(values, 'MANDU_TEST_API_PORT'));

/** 시험 중에 띄우는 API 서버의 주소. */
export const apiUrl = `http://127.0.0.1:${apiPort}`;
export const issuerUrl = `http://127.0.0.1:${required(values, 'MANDU_TEST_KEYCLOAK_PORT')}/realms/mandu-test`;

/** 시험 영역(mandu-test)에 미리 넣어 둔 계정의 공통 비밀번호. */
export const testUserPassword = required(values, 'MANDU_TEST_USER_PASSWORD');
export const testAdminPassword = required(values, 'KEYCLOAK_ADMIN_PASSWORD');

/** API 서버를 시험 환경에 붙여 실행할 때 넘기는 환경 변수. */
/** 시험에서 올린 그림이 들어가는 폴더. */
export const filesDir = join(tmpdir(), 'mandu-acceptance-files');
mkdirSync(filesDir, { recursive: true });

export const apiServerEnv: Record<string, string> = {
  MANDU_DEV_MOCK_RUNS: '1',
  MANDU_GITHUB_FILE: '',
  MANDU_API_HOST: '127.0.0.1',
  MANDU_API_PORT: String(apiPort),
  MANDU_PUBLIC_URL: apiUrl,
  MANDU_OIDC_ISSUER: issuerUrl,
  MANDU_OIDC_CLIENT_ID: required(values, 'MANDU_OIDC_CLIENT_ID'),
  MANDU_OIDC_CLIENT_SECRET: required(values, 'MANDU_OIDC_CLIENT_SECRET'),
  MANDU_SESSION_SECRET: required(values, 'MANDU_SESSION_SECRET'),
  // 여러 시험이 같은 주소에서 로그인하므로 한도를 넉넉히 둔다. 한도 자체는 단위 시험에서 확인한다.
  MANDU_RATE_LIMIT_PER_MINUTE: '100000',
  MANDU_AUTH_RATE_LIMIT_PER_MINUTE: '100000',
  MANDU_ENROLL_RATE_LIMIT_PER_MINUTE: '100000',
  // 시험 환경은 http로 뜬다. 운영에서는 켜지 않는다.
  MANDU_ALLOW_INSECURE_HTTP: '1',
  MANDU_LOG_LEVEL: 'error',
  // API 문서는 켜야 나온다. 로그인한 사람에게만 보이는지 시험한다.
  MANDU_API_DOCS: '1',
  // 업무에 붙이는 그림을 두는 폴더. 시험이 끝나도 남지만 시험용 임시 폴더라 지워도 된다.
  MANDU_FILES_DIR: filesDir,
  PGHOST: appDb.host,
  PGPORT: String(appDb.port),
  PGDATABASE: appDb.database,
  PGUSER: appDb.user,
  PGPASSWORD: appDb.password,
};
