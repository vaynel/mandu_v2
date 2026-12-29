import * as z from 'zod/v4';
import { stripHidden } from './visible.js';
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

export const handoffReasons = {
  'progress.branch_length': '브랜치 이름은 1자부터 200자까지 적으세요.',
  'progress.repository_length': '저장소 별칭은 1자부터 140자까지 적으세요.',
  'progress.hidden_name': '이름에서 공백과 화면에 보이지 않는 문자를 빼세요.',
  'progress.remote_address': '원격 주소 대신 저장소 별칭과 브랜치 이름만 적으세요.',
  'progress.masked_name': '만두가 도구 결과에서 가리는 토큰이나 등록 코드 형식입니다. 다른 이름을 쓰세요.',
  'progress.token_in_name': '이름에 토큰 모양의 값이 있어 거절했습니다. 비밀값을 빼세요.',
  'progress.branch_format': 'Git 브랜치 이름을 확인하세요. 맨 앞의 붙임표, 점으로 시작하는 구간, 연속된 점이나 빗금, 끝의 점이나 .lock, 경로와 Git 금지 문자는 쓸 수 없습니다.',
  'progress.repository_format': '저장소 별칭은 이름 또는 소유자/이름으로 적으세요. 영문, 한글, 숫자, 점, 밑줄, 붙임표를 쓰고 폴더 경로는 빼세요.',
};

// Git의 브랜치 이름 규칙을 문자열로 검사한다. 다른 서버의 저장소나 셸에서 이름을 해석하지 않는다.
const invalidBranch = /^HEAD$|^-|(^|\/)\.|\.lock(\/|$)|[./]$|^\/|\/\/|\.\.|@\{|[~^:?*\[\\]/u;
const repository = /^[a-zA-Z0-9가-힣_.-]+(\/[a-zA-Z0-9가-힣_.-]+)?$/u;
const token = /gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{82}|glpat-[A-Za-z0-9_-]{20}|(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{32}|xox[baprs]-[0-9]{8,}-[A-Za-z0-9-]{16}|(AKIA|ASIA)[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{35}|npm_[A-Za-z0-9]{36}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/u;

// PostgreSQL의 length처럼 유니코드 코드 포인트로 센다. 이름을 다듬어 다른 참조로 바꾸지 않는다.
function nameIssue(value: string, branch: boolean): keyof typeof handoffReasons | null {
  if (!value || Array.from(value).length > (branch ? 200 : 140)) return branch ? 'progress.branch_length' : 'progress.repository_length';
  if (stripHidden(value) !== value || /[\p{White_Space}\p{Cc}\p{Cf}\p{Cs}\ufe0f]/u.test(value)) return 'progress.hidden_name';
  if (/git@|:\/\//i.test(value)) return 'progress.remote_address';
  // config.ts의 공통 가림 규칙으로 원래 이름을 다시 읽지 못하는 경우다.
  if (/mandu_(agt|enr)_[A-Za-z0-9_-]+/.test(value)) return 'progress.masked_name';
  if (token.test(value)) return 'progress.token_in_name';
  if (branch) return invalidBranch.test(value) ? 'progress.branch_format' : null;
  if (!repository.test(value) || value.includes('..') || value.split('/').includes('.')) return 'progress.repository_format';
  return null;
}

function nameInput(branch: boolean) {
  return z.string().superRefine((value, context) => {
    const issue = nameIssue(value, branch);
    if (issue) context.addIssue({ code: 'custom', message: handoffReasons[issue] });
  }).optional();
}

export const handoffInput = {
  repository: nameInput(false).describe('저장소 별칭 또는 소유자/이름(점 허용, 140자까지). 주소나 폴더 경로는 쓰지 않습니다'),
  branch: nameInput(true).describe('원격에 올려 둔 Git 브랜치 이름(200자까지). 예: feat/ui/로그인#1, release/1.2. 주소, 공백, 비밀값은 쓰지 않습니다'),
  unpushed: z.boolean().optional().describe('이 서버에만 있고 아직 올리지 않은 변경이 있으면 true, 없으면 false. 모르면 생략'),
};
