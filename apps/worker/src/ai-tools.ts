/* `mandu`가 붙는 AI 도구. 명령의 --tool로 고르고, 주지 않으면 Claude Code다.
   도구마다 다른 AI 팀원 계정을 쓴다. 누가 한 일인지 구분되고, 자기 작업을 스스로 승인하지 못하는 규칙이 계정을 기준으로 하기 때문이다.
   그래서 한 서버에 토큰 파일이 여럿일 수 있고, 기본 파일 이름이 도구마다 다르다. */

export const AI_TOOLS = ['claude', 'codex', 'antigravity'] as const;
export type AiTool = (typeof AI_TOOLS)[number];

export const AI_TOOL: Record<AiTool, { label: string; kind: string; tokenName: string }> = {
  // kind는 서버로 보내는 도구 종류다. DB의 제약(029)과 apps/api/src/worker/activity.ts의 목록과 같다.
  claude: { label: 'Claude Code', kind: 'claude-code', tokenName: 'agent.token' },
  codex: { label: 'Codex', kind: 'codex', tokenName: 'codex.token' },
  antigravity: { label: 'Antigravity', kind: 'antigravity', tokenName: 'antigravity.token' },
};

export const isAiTool = (value: string | undefined): value is AiTool => AI_TOOLS.some((tool) => tool === value);

/** 명령에 붙일 도구 옵션. Claude Code는 앞서 설치한 명령과 같게 적지 않는다. */
export const toolOption = (tool: AiTool): string => (tool === 'claude' ? '' : ` --tool ${tool}`);
