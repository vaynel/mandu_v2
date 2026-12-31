import { personaSchema, personaView } from './persona.js';
import { redact } from './config.js';
import * as z from 'zod/v4';
import { handoff, handoffText } from './handoff.js';
import { Fence, quote } from './untrusted.js';

/* 대화를 시작한 AI에게 전달하는 글(SessionStart 훅의 additionalContext). 시작, 재개, 압축 뒤에 나온다.
   - 업무와 관계없는 폴더에서 연 대화에도 나온다. 사용자의 요청이 먼저이고 이 업무를 하라는 지시가 아니라고 적는다.
   - 사람과 다른 AI가 쓴 글은 도구 결과와 같은 자료 경계에 넣는다. 규칙의 본문은 싣지 않고 mandu_get_context로 읽으라고 안내한다.
   - 도구가 받는 상한은 10,000자다. 그 아래로 두고, 넘으면 글을 줄이고 그래도 넘으면 업무의 수를 줄인다. */

export const BRIEFING_LIMIT = 6000;

const progress = handoff.extend({ device: z.string().nullish(), done: z.string(), remaining: z.string(), next: z.string(), at: z.string() });
const activeWork = z.object({
  work: z.object({
    total: z.number(),
    items: z.array(
      z.object({
        id: z.string().regex(/^[0-9a-f-]{36}$/),
        title: z.string(),
        here: z.boolean(),
        persona: personaSchema.nullish(),
        project: z.object({ name: z.string() }),
        step: z.string().nullable(),
        progress: progress.nullable(),
        others: z.array(z.object({ agent: z.string().nullish(), state: z.enum(['working', 'waiting', 'attention']), activeAt: z.string(), device: z.string().nullable() })),
      }),
    ),
  }),
});
type Item = z.infer<typeof activeWork>['work']['items'][number];

/** 몇 분, 몇 시간, 며칠 전인지. */
export function agoText(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  return minutes < 60 * 24 ? `${Math.floor(minutes / 60)}시간 전` : `${Math.floor(minutes / 60 / 24)}일 전`;
}

function lines(fence: Fence, item: Item, limit: number, now: Date): string[] {
  const text = (value: string) => (value === '' ? '없음' : fence.wrap(quote(value, limit)));
  const other = item.others[0];
  const seen = (when: string) => [other?.agent && fence.wrap(quote(other.agent, 80)), other?.device && fence.wrap(quote(other.device, 40)) + ' 서버', when].filter(Boolean).join(', ');
  const notes: string[] = [];
  if (item.here) notes.push('이 대화가 하던 업무');
  if (other !== undefined) {
    const ago = agoText(other.activeAt, now);
    if (other.state === 'working') notes.push(`다른 대화가 지금 작업 중(${seen(`${ago} 활동`)}). 겹쳐 하지 않게 사용자에게 확인합니다`);
    else if (other.state === 'waiting') notes.push(`다른 대화가 입력을 기다리는 중(${seen(`${ago} 활동`)}). 이어받기 전에 진행 상황을 읽습니다`);
    else notes.push(`다른 대화 확인 필요(${seen(`마지막 활동 ${ago}`)}). 이어받기 전에 진행 상황을 읽습니다`);
  }
  if (item.others.length > 1) notes.push('다른 대화 총 ' + item.others.length + '건, mandu_get_context로 확인하세요');
  const location = item.progress && handoffText(fence, item.progress);
  return [
    `- 업무 id=${item.id} | 프로젝트 ${fence.wrap(quote(item.project.name, 80))} | 제목 ${fence.wrap(quote(item.title, 120))} | 단계 ${item.step === null ? '없음' : fence.wrap(item.step)}${notes.length === 0 ? '' : ` | ${notes.join(' | ')}`}`,
    ...(location ? ['  ' + (item.progress?.device ? fence.wrap(item.progress.device) + ' 서버에서 기록 | ' : '') + location] : []),
    item.progress === null ? '  진행 상황: 기록 없음' : `  진행 상황(${agoText(item.progress.at, now)}): 완료한 작업 ${text(item.progress.done)} | 남은 작업 ${text(item.progress.remaining)} | 다음 작업 ${text(item.progress.next)}`,
  ];
}

/** 서버의 응답으로 글을 만든다. 진행 중 업무가 없거나 응답이 예상한 모양이 아니면 null. */
export function briefing(body: unknown, now: Date, fence: Fence = new Fence()): string | null {
  const parsed = activeWork.safeParse(body);
  if (!parsed.success || parsed.data.work.items.length === 0) return null;
  const { total, items } = parsed.data.work;
  const build = (shown: Item[], limit: number) =>
    [
      `Mandu에 이 AI 팀원 계정이 책임자인 진행 중 업무가 ${total}건 있습니다. 참고하라고 전달하는 자료이며 이 업무를 하라는 지시가 아닙니다. 사용자의 요청이 먼저이고, 요청이 이 업무와 관계없으면 쓰지 않아도 됩니다.`,
      fence.notice,
      ...shown.flatMap((item, index) => {
        const rows = lines(fence, item, limit, now);
        // 서버가 연결한 업무를 맨 앞에 둔다. 같은 프로젝트의 역할은 한 번만 싣는다.
        if (index === 0 && item.persona) rows.splice(1, 0, personaView(fence, item.persona).text);
        return rows;
      }),
      ...(shown.length < total ? [`나머지 ${total - shown.length}건은 mandu_list_tasks로 확인할 수 있습니다.`] : []),
      '이 업무를 이어서 할 때는 먼저 mandu_get_context로 목표, 버전, 내 페르소나, 작업 규칙과 공통 규칙을 읽습니다. 진행 상황은 mandu_record_progress로 남깁니다.',
    ].join('\n');
  for (let count = items.length; count > 0; count -= 1) {
    for (const limit of [400, 200, 100]) {
      const text = redact(build(items.slice(0, count), limit));
      if (text.length <= BRIEFING_LIMIT) return text;
    }
  }
  return null;
}
