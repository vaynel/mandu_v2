import * as z from 'zod/v4';
import { type Fence, quote } from './untrusted.js';

// 이전 서버는 새 칸을 보내지 않는다. 빠진 값과 "올리지 않은 변경 없음"은 구분한다.
export const handoff = z.object({
  repository: z.string().nullish(),
  branch: z.string().nullish(),
  unpushed: z.boolean().nullish(),
});

export function handoffText(fence: Fence, progress: z.infer<typeof handoff>) {
  const parts: string[] = [];
  if (progress.repository) parts.push('저장소 ' + fence.wrap(progress.repository));
  if (progress.branch) parts.push('올려 둔 브랜치 ' + fence.wrap(progress.branch));
  if (progress.unpushed === true) parts.push('주의! 올리지 않은 변경이 기록한 서버에만 있습니다. 이어받기 전에 확인하세요.');
  if (progress.unpushed === false) parts.push('올리지 않은 변경 없음');
  return parts.join(' | ');
}

export const sessionsSchema = z.array(z.object({
  state: z.enum(['working', 'waiting', 'attention']),
  activeAt: z.iso.datetime({ offset: true }),
  device: z.string().nullable(),
  agent: z.string().nullable(),
  sameSource: z.boolean(),
}));
export type Sessions = z.infer<typeof sessionsSchema>;

const stateLabel = { working: '작업 중', waiting: '입력 대기', attention: '확인 필요' } as const;

// MCP에는 대화 번호가 없다. 같은 서버와 계정에 이어진 대화를 다른 대화라고 단정하지 않는다.
export function sessionNotice(fence: Fence, sessions: Sessions) {
  const lines: string[] = [];
  const data = [];
  for (const sameSource of [false, true]) {
    const group = sessions.filter((item) => item.sameSource === sameSource);
    if (group.length === 0) continue;
    const shown = group.sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working')).slice(0, 5);
    lines.push(sameSource ? '같은 서버와 계정의 대화(현재 대화일 수 있음)' : '다른 서버 또는 다른 AI 계정의 대화');
    for (const item of shown) {
      const agent = item.agent === null ? null : quote(item.agent, 80);
      const device = item.device === null ? null : quote(item.device, 40);
      lines.push(`- ${stateLabel[item.state]} | 서버 ${device ? fence.wrap(device) : '미상'} | AI ${agent ? fence.wrap(agent) : '미상'} | 마지막 활동 ${item.activeAt}`);
      data.push({ state: item.state, active_at: item.activeAt, agent, device, same_source: sameSource });
    }
    if (shown.length < group.length) lines.push(`외 ${group.length - shown.length}건은 업무 상세에서 확인하세요.`);
  }
  const guide = '다른 대화가 작업 중이면 겹쳐 하지 말고 사용자에게 확인하세요. 입력 대기나 확인 필요이면 이어받기 전에 진행 상황을 읽으세요.';
  if (sessions.length) lines.push(guide);
  return { lines, data: { sessions: data, sessions_omitted: sessions.length - data.length, ...(sessions.length ? { session_guidance: guide } : {}) } };
}

// 053의 서버 검사와 같은 범위다. 새 칸은 앞뒤 공백도 고쳐서 보내지 않는다.
const secret = /mandu_(agt|enr)_|gh[pousr]_|github_pat_|glpat-|(^|[/_-])sk[-_]|xox[baprs]-|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza|eyJ|npm_|[a-z0-9]{32}|password|secret|api[-_]?key|access[-_]?token/i;
const branch = /^((feat|feature|fix|bugfix|hotfix|release|chore|docs|test|refactor|perf|build|ci|style|revert|codex)\/)?[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const handoffInput = {
  repository: z.string().min(1).max(32).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).refine((value) => !secret.test(value)).optional()
    .describe('저장소 별칭(영문, 숫자, 밑줄, 붙임표로 32자까지). 주소나 폴더 경로는 쓰지 않습니다'),
  branch: z.string().min(1).max(80).regex(branch).refine((value) => value !== 'HEAD' && !secret.test(value)).optional()
    .describe('원격에 올려 둔 브랜치 이름(80자까지). 예: main, feat/task-handoff. 경로, 명령, 비밀값은 쓰지 않습니다'),
  unpushed: z.boolean().optional().describe('이 서버에만 있고 아직 올리지 않은 변경이 있으면 true, 없으면 false. 모르면 생략'),
};
