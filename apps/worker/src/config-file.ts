import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ConfigError } from './config.js';

/* AI 도구의 JSON 설정 파일을 안전하게 고친다. 훅과 MCP 등록이 함께 쓴다.
   - 확인을 받은 뒤 파일이 그사이 바뀌었으면 쓰지 않는다. 쓰기 전에 원본을 같은 폴더에 복사한다.
   - JSON이 깨졌거나(주석이 든 것도) 객체가 아니면 고치지 않고 멈춘다. 비어 있는 파일은 빈 설정이다.
   - 심볼릭 링크는 가리키는 파일을 고치고, 권한은 그대로 둔다.
   - 파일에는 다른 서비스의 비밀값이 들어 있을 수 있다. 읽은 내용을 화면이나 오류 글에 싣지 않는다. */

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

export const SHAPE = '설정 파일의 내용이 예상한 모양이 아닙니다. 바꾸지 않았습니다. 파일을 확인한 뒤 다시 실행해 주세요.';

export interface Loaded {
  /** 링크를 따라간 실제 파일. 아직 없으면 만들 자리다. */
  file: string;
  /** 파일의 글. 없으면 null. */
  text: string | null;
  settings: Json;
}

const absent = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT';

export async function load(path: string): Promise<Loaded> {
  let file: string;
  try {
    file = await realpath(path);
  } catch (error) {
    if (!absent(error)) throw error;
    // 링크는 있는데 가리키는 파일이 없으면 만들지 않는다. 어디에 만들지는 사용자가 정한다.
    if (await lstat(path).then(() => true, () => false)) throw new ConfigError('설정 파일이 없는 파일을 가리키는 링크입니다. 바꾸지 않았습니다.');
    return { file: path, text: null, settings: {} };
  }
  if (!(await stat(file)).isFile()) throw new ConfigError('설정 파일이 일반 파일이 아닙니다. 바꾸지 않았습니다.');
  const text = await readFile(file, 'utf8');
  let settings: unknown;
  try {
    settings = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    throw new ConfigError(`설정 파일의 JSON이 깨져 있거나 주석이 들어 있습니다(${path}). 바꾸지 않았습니다. 파일을 고친 뒤 다시 실행해 주세요.`);
  }
  if (!isObject(settings)) throw new ConfigError(SHAPE);
  return { file, text, settings };
}

/** 원래 파일의 들여쓰기와 끝 줄바꿈을 따른다. */
export function render(settings: Json, before: string | null): string {
  const indent = before === null ? 2 : (/^[{[]\r?\n([ \t]+)/.exec(before.trimStart())?.[1] ?? 2);
  return JSON.stringify(settings, null, indent) + (before === null || before.endsWith('\n') ? '\n' : '');
}

const backupPath = (file: string, now: Date): string =>
  `${file}.mandu-backup-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(2).toString('hex')}`;

/**
 * 파일을 같은 폴더에 복사해 두고 그 경로를 돌려준다. 파일이 없으면 null이고, 복사하지 못하면 오류다.
 * 설정 파일에는 다른 서비스의 비밀값이 있을 수 있어, 원본의 권한과 상관없이 본인만 읽게(0600) 만든다.
 */
export async function backUp(file: string, now: Date): Promise<string | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if (absent(error)) return null;
    throw new ConfigError('설정 파일을 복사해 두지 못했습니다. 바꾸지 않았습니다.');
  }
  const path = backupPath(file, now);
  try {
    const handle = await open(path, 'wx', 0o600);
    try {
      await handle.chmod(0o600);
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
  } catch {
    await rm(path, { force: true }).catch(() => undefined);
    throw new ConfigError('설정 파일을 복사해 두지 못했습니다. 바꾸지 않았습니다. 폴더의 권한과 남은 공간을 확인해 주세요.');
  }
  return path;
}

/** 원본을 복사해 두고 새 내용으로 바꾼다. 복사한 파일의 경로를 돌려준다(원본이 없었으면 null). */
export async function save(loaded: Loaded, next: string, now: Date): Promise<string | null> {
  const { file, text } = loaded;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  let mode = 0o600;
  let backup: string | null = null;
  if (text !== null) {
    const info = await stat(file);
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new ConfigError('설정 파일의 소유자가 이 사용자가 아닙니다. 바꾸지 않았습니다.');
    await access(file, constants.W_OK).catch(() => {
      throw new ConfigError('설정 파일이 읽기 전용입니다. 바꾸지 않았습니다.');
    });
    mode = info.mode & 0o777;
    backup = await backUp(file, now);
  }
  const temp = `${file}.mandu-${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(temp, 'wx', mode);
    try {
      await handle.writeFile(next, 'utf8');
      // umask와 상관없이 원래의 권한을 그대로 둔다.
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
    // 내용을 보이고 확인을 받는 사이에 다른 프로그램이 파일을 바꿨으면 덮어쓰지 않는다.
    if ((await readFile(file, 'utf8').catch((error: unknown) => (absent(error) ? null : Promise.reject(error)))) !== text) {
      throw new ConfigError('확인하는 사이에 설정 파일이 바뀌었습니다. 바꾸지 않았습니다. 다시 실행해 주세요.');
    }
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    if (backup !== null) await rm(backup, { force: true });
    throw error;
  }
  return backup;
}

/** 사람에게 보이고 확인을 받는 길. 시험에서 바꾼다. */
export interface Io {
  print(line: string): void;
  /** 확인을 받는다. 물을 수 없으면(터미널이 아니면) null. */
  confirm(question: string): Promise<boolean | null>;
  now(): Date;
}

export const terminal: Io = {
  print: (line) => void process.stdout.write(`${line}\n`),
  confirm: async (question) => {
    if (process.stdin.isTTY !== true) return null;
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return /^(y|yes|예|네)$/i.test((await prompt.question(question)).trim());
    } finally {
      prompt.close();
    }
  },
  now: () => new Date(),
};

/** 바꾸기 전에 확인을 받는다. 그만두면 false. 물을 수 없으면 아무것도 바꾸지 않고 멈춘다. */
export async function confirmed(io: Io, yes: boolean): Promise<boolean> {
  if (yes) return true;
  const answer = await io.confirm('적용할까요? [y/N] ');
  if (answer === null) throw new ConfigError('확인을 받을 수 없어 바꾸지 않았습니다. 내용을 확인했으면 --yes를 붙여 다시 실행해 주세요.');
  if (!answer) io.print('그만두었습니다. 아무것도 바꾸지 않았습니다.');
  return answer;
}
