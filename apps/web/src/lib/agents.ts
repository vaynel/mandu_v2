import type { IssuedEnrollment, MyAgent } from './api.js';

/* 내 AI 팀원 화면의 판단. 화면과 떼어 두어 따로 시험한다. */

/** 묶은 mandu 명령을 받아 두는 자리. 설계와 docs/08의 설치 안내와 같은 경로다. */
const CLI_PATH = '~/.local/share/mandu/mandu.mjs';

/** AI 팀원을 쓸 AI 도구. id는 `mandu`의 --tool에 주는 값이다(apps/worker/src/ai-tools.ts와 같다). */
export const AI_TOOLS = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
] as const;
export type AiTool = (typeof AI_TOOLS)[number]['id'];
export const aiToolLabel = (tool: AiTool): string => AI_TOOLS.find((item) => item.id === tool)!.label;
/** 처음에 골라 둘 도구. AI 팀원의 이름에 도구 이름이 들어 있으면 그것이고, 알 수 없으면 null이라 사람이 고른다. */
export const suggestTool = (agentName: string): AiTool | null => AI_TOOLS.find((item) => agentName.toLowerCase().includes(item.id))?.id ?? null;

/** 셸에 붙여 넣을 값. 안전한 글자뿐이면 그대로, 아니면 작은따옴표로 감싼다(apps/worker의 shellQuote와 같은 규칙). */
const shellQuote = (value: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

/**
 * 붙일 서버의 터미널에 그대로 붙여 넣는 한 줄: 명령 파일을 이 Mandu에서 받고 `mandu enroll`을 실행한다.
 * 등록 코드는 넣지 않는다. 명령이 물을 때 따로 붙여 넣는다(프로세스 목록과 셸 기록에 남지 않게).
 * account는 이미 붙어 있던 서버를 다시 붙일 때의 AI 계정 코드다. 그 자리의 토큰 파일을 바꾸게 하고, 그 파일이 다른 AI 팀원의 것이면 명령이 등록 코드를 쓰기 전에 멈춘다.
 */
export function enrollCommand(origin: string, account: string | null, tool: AiTool = 'claude'): string {
  const url = shellQuote(origin);
  return `mkdir -p ~/.local/share/mandu && curl -fsS ${shellQuote(`${origin}/cli/mandu.mjs`)} -o ${CLI_PATH} && node ${CLI_PATH} enroll --url ${url}${tool === 'claude' ? '' : ` --tool ${tool}`}${account === null ? '' : ` --replace --account ${shellQuote(account)}`}`;
}

/** waiting: 아직 쓰지 않음. attached: 이 코드로 서버가 붙음. gone: 쓰이지 않고 끝났거나 취소됨. */
export type EnrollmentProgress = 'waiting' | 'attached' | 'gone';

/**
 * 방금 만든 코드가 어떻게 됐는지를 새로 읽은 목록에서 알아낸다.
 * 코드가 열린 목록에서 사라졌고, 그 이름의 서버가 코드를 만든 뒤에 붙었으면(또는 다시 붙었으면) 붙은 것이다.
 * 코드를 만든 때는 만료의 10분 전이다. 시각은 모두 서버의 것이라 이 기기의 시계와 상관없다.
 */
export function enrollmentProgress(agent: MyAgent | undefined, issued: Pick<IssuedEnrollment, 'id' | 'deviceName' | 'expiresAt'>, deviceId: string | null): EnrollmentProgress {
  if (agent === undefined) return 'gone';
  if (agent.enrollments.some((item) => item.id === issued.id)) return 'waiting';
  const createdAt = Date.parse(issued.expiresAt) - 10 * 60_000;
  const attached = agent.devices.some(
    (device) =>
      device.state === 'live' &&
      (deviceId === null ? device.name.toLowerCase() === issued.deviceName.toLowerCase() : device.id === deviceId) &&
      // 새 서버는 붙은 때가, 다시 붙인 서버는 마지막으로 쓴 때가 코드를 만든 뒤다.
      Date.parse(deviceId === null ? device.createdAt : device.lastSeenAt) >= createdAt,
  );
  return attached ? 'attached' : 'gone';
}
