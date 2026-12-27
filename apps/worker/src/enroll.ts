import { existsSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';
import * as z from 'zod/v4';
import { AI_TOOL, type AiTool } from './ai-tools.js';
import { errorOf, ManduApiError, readJson } from './client.js';
import { ConfigError, defaultTokenFile, parseOrigin } from './config.js';
import { hooksInstallCommand } from './hooks.js';
import { mcpInstallCommand } from './mcp-install.js';
import { readSecretLine } from './secret-input.js';
import { takeTool } from './status.js';
import { newToken, stageTokenFile, tokenHashText } from './token-file.js';
import { CLIENT_VERSION } from './version.js';

/* `mandu enroll`: 이 서버를 AI 팀원 계정에 붙인다.
   - 책임지는 사람이 Mandu에서 만든 일회용 등록 코드를 숨김 입력으로 받는다. 명령의 인수와 환경 변수로는 받지 않는다(docs/14 CF-1).
   - 토큰은 이 서버에서 만들어 본인만 읽는 임시 파일에 쓰고, 지문만 보낸다. 서버가 받아 준 뒤에 임시 파일을 토큰 파일로 놓는다.
   - 어느 계정에 붙는지, 서버의 이름이 무엇인지는 코드를 만들 때 정해져 있다. 이 명령은 고르지 못한다.
   - 코드와 토큰은 표준 출력, 표준 오류, 오류 글에 싣지 않는다. */

export const ENROLL_USAGE = [
  '사용법: mandu enroll --url <Mandu 주소(https)> [--tool claude|codex|antigravity] [--token-file <토큰 파일의 절대 경로>] [--replace]',
  '  등록 코드는 물어볼 때 붙여 넣습니다. 명령의 인수나 환경 변수로 주지 않습니다.',
  '  --tool은 이 AI 팀원을 쓸 AI 도구입니다. 주지 않으면 Claude Code입니다. 도구마다 다른 AI 팀원을 붙이며 토큰 파일도 따로 씁니다.',
  '  토큰 파일을 주지 않으면 ~/.config/mandu/<Mandu 호스트>/ 의 agent.token(Claude Code), codex.token, antigravity.token 에 씁니다.',
  '  그 자리에 토큰 파일이 이미 있으면 멈춥니다. 같은 서버를 다시 붙일 때는 --replace, 다른 AI를 붙일 때는 --tool이나 --token-file로 다른 자리를 고릅니다.',
].join('\n');

const CODE = /^mandu_enr_[A-Za-z0-9_-]{43}$/;

export interface EnrollArgs {
  origin: string;
  tokenFile: string;
  /** 이 AI 팀원을 쓸 AI 도구. */
  tool: AiTool;
  /** 이미 있는 토큰 파일을 바꿔도 된다(같은 서버를 다시 붙일 때). */
  replace?: boolean;
}

/** 옵션을 읽는다. 모르는 옵션이나 남는 값이 있으면 아무것도 하지 않게 오류를 낸다. 받은 값은 오류 글에 싣지 않는다(잘못 붙여 넣은 코드일 수 있다). */
export function parseEnrollArgs(given: readonly string[], home?: string): EnrollArgs {
  const { tool = 'claude', rest: args } = takeTool(given);
  let url: string | undefined;
  let tokenFile: string | undefined;
  let replace = false;
  for (let index = 0; index < args.length; ) {
    const key = args[index];
    if (key === '--replace' && !replace) {
      replace = true;
      index += 1;
      continue;
    }
    const value = args[index + 1];
    if (key === '--url' && value !== undefined && url === undefined) url = value;
    else if (key === '--token-file' && value !== undefined && tokenFile === undefined) tokenFile = value;
    else throw new ConfigError('받지 않는 인수가 있습니다. 등록 코드는 인수로 주지 않고, 물어볼 때 붙여 넣습니다.');
    index += 2;
  }
  const origin = parseOrigin(url, '--url');
  if (tokenFile !== undefined && !isAbsolute(tokenFile)) throw new ConfigError('--token-file은 절대 경로여야 합니다.');
  return { origin, tool, tokenFile: tokenFile ?? defaultTokenFile(origin, home, tool), ...(replace ? { replace: true } : {}) };
}

const enrolled = z.object({
  device: z.object({ id: z.string(), name: z.string() }),
  account: z.object({ id: z.string(), displayName: z.string(), managedBy: z.object({ displayName: z.string() }) }),
  expiresAt: z.string(),
});
export type Enrolled = z.infer<typeof enrolled>;

export interface EnrollOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  /** 새 토큰을 만드는 함수. 시험에서만 바꾼다. */
  newToken?: () => string;
}

/**
 * 코드와 새 토큰의 지문을 보내 이 서버를 붙이고, 토큰 파일을 놓는다.
 * 응답을 받지 못했으면 같은 본문을 한 번만 다시 보낸다. 서버는 같은 코드와 같은 지문을 같은 요청으로 본다.
 * 실패하면 토큰 파일을 건드리지 않고 임시 파일을 지운다.
 */
export async function enroll(args: Pick<EnrollArgs, 'origin' | 'tokenFile'>, code: string, options: EnrollOptions = {}): Promise<Enrolled> {
  if (!CODE.test(code)) throw new ConfigError('등록 코드의 형식이 다릅니다. Mandu에서 만든 코드를 그대로 붙여 넣어 주세요.');
  const send = options.fetch ?? fetch;
  const token = (options.newToken ?? newToken)();
  const staged = await stageTokenFile(args.tokenFile, token);
  // 본문은 한 번만 만든다. 다시 보내는 요청이 글자 하나까지 같아야 한다. 토큰의 원문은 넣지 않는다.
  const body = JSON.stringify({ code, tokenHash: tokenHashText(token), host: hostname().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100), clientVersion: CLIENT_VERSION });
  const once = async (): Promise<Enrolled> => {
    let response: Response;
    let parsed: unknown;
    try {
      response = await send(new URL('/worker/v1/enrollments', args.origin), {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body,
        // 다른 주소로 넘기는 응답을 따라가지 않는다. 코드가 정한 주소 밖으로 나가지 않게 한다.
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
      parsed = await readJson(response);
    } catch (error) {
      if (error instanceof ManduApiError) throw error;
      // 연결 실패나 시간 초과. 원인 글에는 주소가 들어 있을 수 있어 싣지 않는다.
      throw new ManduApiError(0, 'unreachable', null, null, true);
    }
    if (!response.ok) throw errorOf(response.status, parsed);
    const result = enrolled.safeParse(parsed);
    if (!result.success) throw new ManduApiError(response.status, 'unavailable');
    return result.data;
  };
  try {
    let result: Enrolled;
    try {
      result = await once();
    } catch (error) {
      if (!(error instanceof ManduApiError) || (error.code !== 'unreachable' && error.status < 500)) throw error;
      await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 500));
      result = await once();
    }
    await staged.commit();
    return result;
  } catch (error) {
    await staged.discard();
    throw error;
  }
}

/** 실패를 사람이 읽을 안내 한 줄로 바꾼다. 서버의 글이나 받은 값은 싣지 않는다. */
export function explainEnrollFailure(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof ManduApiError) {
    switch (error.code) {
      case 'unauthenticated':
        return '등록하지 못했습니다. 코드가 틀렸거나, 10분이 지났거나, 이미 쓰였습니다. Mandu의 서버 목록에 모르는 서버가 생기지 않았는지 확인하고(있으면 끊고), 새 코드를 만들어 다시 실행해 주세요.';
      case 'rate_limited':
        return `요청이 너무 많습니다. ${error.retryAfterSeconds ?? 60}초 뒤에 다시 실행해 주세요.`;
      case 'forbidden':
      case 'invalid_request':
        return '서버가 요청을 받지 않았습니다. 주소가 Mandu의 주소인지, 이 명령이 서버와 같은 버전인지 확인해 주세요(mandu.mjs를 다시 받습니다).';
      case 'unreachable':
        return 'Mandu 주소에 닿지 못했습니다. 주소, 사설망 연결, 서버 인증서를 확인해 주세요. 붙었는지는 Mandu의 서버 목록에서 확인합니다.';
      default:
        return 'Mandu 서버가 요청을 처리하지 못했습니다. 잠시 뒤에 새 코드로 다시 실행해 주세요.';
    }
  }
  // 파일 오류(권한 없음, 디스크 가득 참 등). 경로는 싣지 않고 오류의 종류만 알린다.
  const fileCode = (error as { code?: unknown } | null)?.code;
  if (typeof fileCode === 'string' && /^E[A-Z]+$/.test(fileCode)) {
    return `토큰 파일을 쓰지 못했습니다(${fileCode}). 경로와 폴더의 권한을 확인해 주세요. Mandu의 서버 목록에 이 서버가 이미 생겼으면 다시 붙이는 코드를 새로 만들어 실행합니다.`;
  }
  return `등록하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'}).`;
}

/** 화면에 적는 밖에서 온 글(이름)에서 제어 문자를 빼고 길이를 줄인다. 터미널의 제어 문자열이 실행되지 않게 한다. */
export const plain = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 200);

/** 셸에 붙여 넣을 값. 안전한 글자뿐이면 그대로, 아니면 작은따옴표로 감싼다. */
export const shellQuote = (value: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

/** AI 도구의 정식 명령으로 MCP 업무 도구를 사용자 범위로 등록하는 한 줄. 경로만 들어가고 토큰의 값은 들어가지 않는다. */
export function mcpAddCommand(config: { origin: string; tokenFile: string }, node: string, script: string, tool: 'claude' | 'codex' = 'claude'): string {
  const [head, option] = tool === 'claude' ? ['claude mcp add --scope user mandu', '-e'] : ['codex mcp add mandu', '--env'];
  return `${head} ${option} MANDU_URL=${shellQuote(config.origin)} ${option} MANDU_TOKEN_FILE=${shellQuote(config.tokenFile)} -- ${shellQuote(node)} ${shellQuote(script)} mcp`;
}

/** 지금 도는 명령 파일의 절대 경로(링크를 따라간 곳). */
export function scriptPath(): string {
  const entry = process.argv[1] ?? '';
  try {
    return realpathSync(entry);
  } catch {
    return entry;
  }
}

export async function runEnroll(args: readonly string[], print: (line: string) => void = (line) => void process.stdout.write(`${line}\n`)): Promise<void> {
  const parsed = parseEnrollArgs(args);
  // 같은 자리에 다른 AI의 토큰이 있으면 덮어써 그 서버를 못 쓰게 만든다. 코드를 받기 전에 멈춘다.
  if (parsed.replace !== true && existsSync(parsed.tokenFile)) {
    throw new ConfigError('토큰 파일이 이미 있습니다. 이 서버를 다시 붙이는 것이면 --replace를, 다른 AI 팀원을 붙이는 것이면 --tool로 그 팀원을 쓸 도구를 고르거나 --token-file로 다른 경로를 주세요.');
  }
  const code = await readSecretLine('등록 코드(화면에 보이지 않습니다): ');
  const result = await enroll(parsed, code);
  print(`이 서버를 붙였습니다.`);
  print(`AI 팀원: ${plain(result.account.displayName)} (${plain(result.account.id)})`);
  print(`책임지는 사람: ${plain(result.account.managedBy.displayName)}`);
  print(`서버 이름: ${plain(result.device.name)}`);
  print(`토큰 만료: ${plain(result.expiresAt)} (14일 동안 쓰지 않으면 그 전에 끝남)`);
  print(`토큰 파일: ${parsed.tokenFile}`);
  print('');
  const { label } = AI_TOOL[parsed.tool];
  const [node, script] = [process.execPath, scriptPath()];
  print(`${label}에 업무 도구를 등록하려면 아래 한 줄을 실행하세요(이 서버의 모든 폴더에서 보입니다):`);
  print(parsed.tool === 'claude' ? mcpAddCommand(parsed, node, script) : mcpInstallCommand(parsed, node, script, parsed.tool));
  print('');
  print('작업 과정을 Mandu에 자동으로 기록하려면 아래 한 줄을 실행하세요(바뀔 설정을 먼저 보이고 확인을 받습니다):');
  print(hooksInstallCommand(parsed, node, script, parsed.tool));
  print('');
  print(`확인: ${shellQuote(node)} ${shellQuote(script)} status --url ${shellQuote(parsed.origin)}`);
  if (parsed.tool === 'claude') print('이 AI 팀원은 Claude Code용으로 붙였습니다. Codex나 Antigravity는 다른 AI 팀원의 등록 코드로 mandu enroll --tool codex(또는 antigravity)를 실행해 붙입니다.');
}
