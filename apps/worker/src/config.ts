import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AI_TOOL, type AiTool } from './ai-tools.js';

/* `mandu mcp`의 설정(`mandu enroll`과 `mandu status`도 같은 확인을 쓴다). 받는 것은 둘뿐이다: Mandu 주소(MANDU_URL)와 AI 팀원 토큰 파일의 경로(MANDU_TOKEN_FILE).
   DB 접속 정보, 세션 비밀값, 모델 API 키는 받지 않는다(docs/14 AI-7).
   토큰은 환경 변수의 값이나 명령의 인수로 받지 않는다. 프로세스 목록과 설정 파일에 남기 때문이다(docs/14 CF-1).
   오류 글에는 설정의 이름만 적고 값은 적지 않는다(docs/14 CF-2). */

/** 설정이나 토큰 파일이 잘못됐을 때의 오류. 글에는 값이 들어가지 않는다. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Config {
  /** Mandu 주소의 출처(예: https://mandu.example). 경로는 붙지 않는다. */
  origin: string;
  /** AI 팀원 토큰 파일의 절대 경로. */
  tokenFile: string;
}

// 접두 뒤에 무작위 32바이트를 base64url로 적은 43자(packages/db/src/tokens.ts와 같은 형식).
const TOKEN = /^mandu_agt_[A-Za-z0-9_-]{43}$/;
/** 토큰 파일에서 읽는 가장 큰 크기. 토큰은 53자다. 다른 파일을 가리켰을 때 통째로 읽지 않는다. */
const TOKEN_FILE_MAX_BYTES = 256;
// 로컬 개발과 시험에서만 http를 받는 호스트. 그 밖의 http는 토큰이 평문으로 나가므로 거절한다.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Mandu 주소를 확인하고 출처만 돌려준다. label은 오류 글에 적을 설정의 이름이다(값은 적지 않는다). */
export function parseOrigin(rawUrl: string | undefined, label = 'MANDU_URL'): string {
  if (rawUrl === undefined || rawUrl === '') throw new ConfigError(`${label}이 없습니다. Mandu 주소를 https로 적어 주세요.`);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ConfigError(`${label}이 주소 형식이 아닙니다.`);
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !local) {
    throw new ConfigError(`${label}은 https 주소여야 합니다. http는 127.0.0.1과 localhost에만 받습니다.`);
  }
  // 주소에 계정이나 질의 값을 실어 보내는 실수를 받지 않는다(기록에 남는다).
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || (url.pathname !== '/' && url.pathname !== '')) {
    throw new ConfigError(`${label}에는 주소만 적습니다. 경로, 질의 값, 계정 정보를 붙이지 않습니다.`);
  }
  return url.origin;
}

/**
 * 토큰 파일의 기본 경로: ~/.config/mandu/<Mandu 호스트>/agent.token(Codex는 codex.token, Antigravity는 antigravity.token). `mandu enroll`이 여기에 쓰고 `mandu status`가 여기서 찾는다.
 * 호스트는 확인을 마친 주소에서만 얻는다. 포트의 쌍점은 폴더 이름에 쓰지 않는다.
 */
export function defaultTokenFile(origin: string, home: string = homedir(), tool: AiTool = 'claude'): string {
  return join(home, '.config', 'mandu', new URL(origin).host.replace(/[^A-Za-z0-9.-]/g, '_'), AI_TOOL[tool].tokenName);
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const origin = parseOrigin(env.MANDU_URL);
  const tokenFile = env.MANDU_TOKEN_FILE;
  if (tokenFile === undefined || tokenFile === '') throw new ConfigError('MANDU_TOKEN_FILE이 없습니다. AI 팀원 토큰 파일의 절대 경로를 적어 주세요.');
  if (!isAbsolute(tokenFile)) throw new ConfigError('MANDU_TOKEN_FILE은 절대 경로여야 합니다.');
  return { origin, tokenFile };
}

/**
 * 토큰 파일에서 토큰을 읽는다. 호출마다 다시 읽어, 이 서버를 다시 붙이거나 토큰을 교체하면 다음 호출부터 새 토큰을 쓴다.
 * 본인만 읽는 일반 파일(권한 0600 이하)이고 내용이 토큰 형식일 때만 돌려준다.
 * 연 파일 그대로의 정보를 확인한다. 확인과 읽기 사이에 파일이 바뀌어도 확인한 그 파일을 읽는다.
 */
export async function readToken(tokenFile: string): Promise<string> {
  let handle;
  try {
    // 마지막 구간이 심볼릭 링크면 열지 않는다. 다른 사람이 바꿔 놓은 링크를 따라가지 않는다.
    // O_NONBLOCK: 경로가 FIFO나 장치를 가리켜도 여는 데서 멈추지 않는다. 일반 파일인지는 연 뒤에 확인한다.
    handle = await open(tokenFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new ConfigError('토큰 파일을 열 수 없습니다. 경로와 파일이 있는지 확인해 주세요. 이 서버를 아직 붙이지 않았으면 mandu enroll로 붙입니다.');
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ConfigError('토큰 파일이 일반 파일이 아닙니다.');
    if ((info.mode & 0o077) !== 0) throw new ConfigError('토큰 파일을 다른 사용자가 읽을 수 있습니다. 권한을 0600으로 바꿔 주세요(chmod 600).');
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new ConfigError('토큰 파일의 소유자가 이 프로세스의 사용자가 아닙니다.');
    if (info.size > TOKEN_FILE_MAX_BYTES) throw new ConfigError('토큰 파일의 내용이 토큰 형식이 아닙니다.');
    const token = (await handle.readFile('utf8')).trim();
    if (!TOKEN.test(token)) throw new ConfigError('토큰 파일의 내용이 토큰 형식이 아닙니다. 책임지는 사람이 이 서버를 다시 붙여야 합니다(mandu enroll).');
    return token;
  } finally {
    await handle.close();
  }
}

const TOKEN_ANYWHERE = /mandu_agt_[A-Za-z0-9_-]+/g;
const CODE_ANYWHERE = /mandu_enr_[A-Za-z0-9_-]+/g;

/** 밖으로 내보내는 글에서 토큰과 등록 코드 모양의 값을 가린다. 그 값을 글에 넣는 코드는 없지만, 넣게 되더라도 새지 않게 한 번 더 막는다. */
export function redact(text: string): string {
  return text.replace(TOKEN_ANYWHERE, 'mandu_agt_[가림]').replace(CODE_ANYWHERE, 'mandu_enr_[가림]');
}
