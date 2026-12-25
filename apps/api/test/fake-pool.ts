import type { Pool } from '@mandu/db';

/* DB 없이 경로의 순서와 실패 처리를 확인할 때 쓰는 가짜 연결 풀.
   권한 판단은 DB 함수가 하므로, 여기서는 "DB가 이렇게 답했을 때 API가 무엇을 하는지"만 본다. */

export const SESSION_COOKIE = `__Host-mandu_session=${'a'.repeat(43)}`;
export const USER_PUBLIC_ID = '11111111-1111-4111-8111-111111111111';
export const AGENT_PUBLIC_ID = '22222222-2222-4222-8222-222222222222';

/** DB 함수가 거절할 때 던지는 오류와 같은 모양. */
export function dbError(code: 'MD400' | 'MD403' | 'MD409', message: string): Error {
  return Object.assign(new Error(message), { code });
}

export type Answer = (text: string, params: readonly unknown[]) => unknown[] | undefined;

/**
 * 조회문을 answer에 넘겨 돌려준 행으로 답한다. answer가 답하지 않은(undefined) 조회문은 빈 결과다.
 * 세션 조회에는 로그인한 계정 한 명을 돌려준다. 부른 조회문은 순서대로 seen에 남는다.
 */
export function fakePool(answer: Answer, seen: string[] = []): Pool {
  const query = async (text: string, params: readonly unknown[] = []) => {
    seen.push(text);
    if (text.includes('mandu.find_session')) {
      return { rows: [{ user_id: '7', public_id: USER_PUBLIC_ID, display_name: '시험 계정', is_install_admin: false, can_create_projects: false, kind: 'human' }] };
    }
    if (text.includes('mandu.find_agent_token')) {
      // 지문마다 다른 AI 계정으로 답한다. 같은 토큰은 같은 계정이다.
      const hash = (params[0] as Buffer).toString('hex');
      return { rows: [{ user_id: String(1000 + (parseInt(hash.slice(0, 6), 16) % 1000)), public_id: AGENT_PUBLIC_ID, display_name: '시험 AI' }] };
    }
    return { rows: answer(text, params) ?? [] };
  };
  return { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
}
