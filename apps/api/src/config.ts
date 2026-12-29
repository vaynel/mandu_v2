import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export interface Config {
  githubFile?: string;
  host: string;
  port: number;
  /** 브라우저가 Mandu에 접속하는 주소. 쿠키 속성, 로그인 콜백, 요청 출처 확인의 기준이다. */
  publicUrl: URL;
  oidc: {
    issuer: URL;
    clientId: string;
    clientSecret: string;
  };
  /** 로컬 개발과 시험에서만 켠다. http 주소와 Secure 없는 쿠키를 허용한다. */
  allowInsecureHttp: boolean;
  /** 앞단 프록시(Caddy)의 전달 헤더를 믿을지 여부. 프록시 뒤에 둘 때만 켠다. */
  trustProxy: boolean;
  sessionTtlSeconds: number;
  /** 세션 지문을 만드는 비밀값. DB와 따로 보관한다. 바꾸면 모든 세션이 끝난다. */
  sessionSecret: string;
  /** 같은 주소에서 1분 동안 받는 요청 수. 로그인 경로는 따로 더 낮게 둔다. */
  rateLimit: {
    perMinute: number;
    authPerMinute: number;
    /** 워커 주소(/worker/v1)에서 AI 팀원 계정 하나가 1분 동안 보낼 수 있는 요청 수. 주소가 아니라 계정으로 센다. */
    workerPerMinute: number;
    /** 그 가운데 쓰기 요청 수. 읽기보다 낮게 둔다. */
    workerWritePerMinute: number;
    /** 훅이 부르는 경로(활동 신호, 시작할 때의 요약)의 요청 수. 위의 두 한도와 따로 센다. */
    workerSignalPerMinute: number;
    /** 등록 경로(POST /worker/v1/enrollments)에 같은 주소가 1분 동안 보낼 수 있는 요청 수. 인증 전의 경로라 주소로 세고 낮게 둔다. */
    enrollPerMinute: number;
  };
  logLevel: string;
  /** API 문서(/api/docs)를 제공할지. 개발 서버에서만 켠다. 켜도 로그인한 사람에게만 보인다. */
  apiDocs: boolean;
  mockRuns?: boolean;
  /** 업무에 붙이는 그림을 두는 비공개 폴더. 화면 파일 폴더와 달라야 한다. 비워 두면 그림을 올릴 수 없다. */
  filesDir?: string;
  /** 묶은 `mandu` 명령(mandu.mjs)과 그 SHA-256 파일이 있는 폴더. 지정하면 /cli/ 아래로 내려 준다. 비워 두면 내려 주지 않는다. */
  cliDir?: string;
  /** 빌드한 화면 파일이 있는 폴더. 지정하면 API가 화면도 함께 제공한다. 프록시가 따로 제공하면 비워 둔다. */
  webDir?: string;
}

type Env = Record<string, string | undefined>;

class ConfigError extends Error {
  constructor(key: string, reason: string) {
    // 값은 싣지 않는다. 비밀값이 로그에 남지 않게 한다.
    super(`Invalid configuration ${key}: ${reason}`);
    this.name = 'ConfigError';
  }
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function required(env: Env, key: string): string {
  const value = env[key];
  if (value === undefined || value === '') throw new ConfigError(key, 'is required');
  return value;
}

function flag(env: Env, key: string): boolean {
  const value = env[key];
  if (value === undefined || value === '' || value === '0') return false;
  if (value === '1') return true;
  throw new ConfigError(key, 'must be 0 or 1');
}

function integer(env: Env, key: string, fallback: number, min: number, max: number): number {
  const value = env[key];
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!/^[0-9]+$/.test(value) || number < min || number > max) throw new ConfigError(key, `must be an integer from ${min} to ${max}`);
  return number;
}

function url(env: Env, key: string, allowInsecureHttp: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(required(env, key));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(key, 'must be a URL');
  }
  if (parsed.username !== '' || parsed.password !== '') throw new ConfigError(key, 'must not contain credentials');
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && allowInsecureHttp && LOCAL_HOSTS.has(parsed.hostname)) return parsed;
  throw new ConfigError(key, 'must use https (http is allowed only for this machine with MANDU_ALLOW_INSECURE_HTTP=1)');
}

/** 환경 변수에서 설정을 읽고 검증한다. 잘못된 값이 있으면 시작하지 않는다. */
export function loadConfig(env: Env = process.env): Config {
  const allowInsecureHttp = flag(env, 'MANDU_ALLOW_INSECURE_HTTP');
  const publicUrl = url(env, 'MANDU_PUBLIC_URL', allowInsecureHttp);
  if (publicUrl.pathname !== '/' || publicUrl.search !== '' || publicUrl.hash !== '') {
    throw new ConfigError('MANDU_PUBLIC_URL', 'must be an origin without a path');
  }
  const githubFile = env.MANDU_GITHUB_FILE || undefined;
  if (githubFile && !isAbsolute(githubFile)) throw new ConfigError('MANDU_GITHUB_FILE', 'must be an absolute path');
  const filesDir = env.MANDU_FILES_DIR === undefined || env.MANDU_FILES_DIR === '' ? undefined : env.MANDU_FILES_DIR;
  if (filesDir !== undefined && (!isAbsolute(filesDir) || !existsSync(filesDir))) {
    throw new ConfigError('MANDU_FILES_DIR', 'must be an absolute path to an existing folder');
  }
  const webDir = env.MANDU_WEB_DIR === undefined || env.MANDU_WEB_DIR === '' ? undefined : env.MANDU_WEB_DIR;
  if (webDir !== undefined && (!isAbsolute(webDir) || !existsSync(join(webDir, 'index.html')))) {
    throw new ConfigError('MANDU_WEB_DIR', 'must be an absolute path to a folder that contains index.html');
  }
  const cliDir = env.MANDU_CLI_DIR === undefined || env.MANDU_CLI_DIR === '' ? undefined : env.MANDU_CLI_DIR;
  if (cliDir !== undefined && (!isAbsolute(cliDir) || !existsSync(join(cliDir, 'mandu.mjs')) || !existsSync(join(cliDir, 'mandu.mjs.sha256')))) {
    throw new ConfigError('MANDU_CLI_DIR', 'must be an absolute path to a folder that contains mandu.mjs and mandu.mjs.sha256');
  }
  const sessionSecret = required(env, 'MANDU_SESSION_SECRET');
  if (sessionSecret.length < 32) throw new ConfigError('MANDU_SESSION_SECRET', 'must be at least 32 characters');
  return {
    host: env.MANDU_API_HOST === undefined || env.MANDU_API_HOST === '' ? '127.0.0.1' : env.MANDU_API_HOST,
    port: integer(env, 'MANDU_API_PORT', 3000, 1, 65535),
    publicUrl,
    oidc: {
      issuer: url(env, 'MANDU_OIDC_ISSUER', allowInsecureHttp),
      clientId: required(env, 'MANDU_OIDC_CLIENT_ID'),
      clientSecret: required(env, 'MANDU_OIDC_CLIENT_SECRET'),
    },
    allowInsecureHttp,
    trustProxy: flag(env, 'MANDU_TRUST_PROXY'),
    sessionTtlSeconds: integer(env, 'MANDU_SESSION_TTL_SECONDS', 8 * 60 * 60, 60, 24 * 60 * 60),
    sessionSecret,
    rateLimit: {
      perMinute: integer(env, 'MANDU_RATE_LIMIT_PER_MINUTE', 600, 1, 100_000),
      authPerMinute: integer(env, 'MANDU_AUTH_RATE_LIMIT_PER_MINUTE', 30, 1, 100_000),
      workerPerMinute: integer(env, 'MANDU_WORKER_RATE_LIMIT_PER_MINUTE', 300, 1, 100_000),
      workerWritePerMinute: integer(env, 'MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE', 60, 1, 100_000),
      workerSignalPerMinute: integer(env, 'MANDU_WORKER_SIGNAL_RATE_LIMIT_PER_MINUTE', 120, 1, 100_000),
      enrollPerMinute: integer(env, 'MANDU_ENROLL_RATE_LIMIT_PER_MINUTE', 10, 1, 100_000),
    },
    logLevel: env.MANDU_LOG_LEVEL === undefined || env.MANDU_LOG_LEVEL === '' ? 'info' : env.MANDU_LOG_LEVEL,
    mockRuns: flag(env, 'MANDU_DEV_MOCK_RUNS'),
    apiDocs: flag(env, 'MANDU_API_DOCS'),
    ...(githubFile && { githubFile }),
    ...(filesDir === undefined ? {} : { filesDir }),
    ...(cliDir === undefined ? {} : { cliDir }),
    ...(webDir === undefined ? {} : { webDir }),
  };
}
