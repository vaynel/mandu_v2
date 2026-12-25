import { type AgentAccount, agentTokenHash, findAgentToken, type Pool } from '@mandu/db';
import type { FastifyRequest } from 'fastify';
import { unauthenticated } from '../errors.js';

/* 워커 주소(/worker/v1)의 인증. AI 팀원 토큰을 Authorization 헤더로만 받는다.
   쿠키는 읽지 않는다. 브라우저에서 이 주소에 닿아도 로그인한 세션으로는 인증되지 않는다.
   토큰은 주소의 질의 값이나 본문으로도 받지 않는다(기록과 참조 주소에 남는다).
   토큰은 서버(mandu.agent_devices)에 묶여 있다. 인증은 계정과 함께 그 서버를 찾아 요청에 붙인다.
   서버별 토큰이 1단계의 정식 방식이다. 키 소유 증명(2단계)으로 올릴 때는 이 파일의 주체 확인만 바꾼다. 경로와 처리기는 그대로다. */

const BEARER = /^Bearer ([A-Za-z0-9_-]{1,128})$/;
const authenticated = new WeakMap<FastifyRequest, AgentAccount>();
// 요청을 인증한 토큰의 지문. 토큰을 교체할 때 "지금 토큰"을 DB에 알리는 데만 쓴다. 원문은 어디에도 두지 않는다.
const tokenHashes = new WeakMap<FastifyRequest, Buffer>();

/**
 * 요청의 토큰으로 AI 팀원 계정을 찾아 요청에 붙인다. 요청마다 DB에서 토큰과 계정의 지금 상태를 다시 읽는다.
 * 토큰이 없거나, 형식이 다르거나, 틀렸거나, 끝났거나, 회수했거나, 서버를 끊었거나, 계정이나 책임지는 사람이 정지됐으면 모두 같은 401이다.
 */
export async function authenticateAgent(pool: Pool, request: FastifyRequest): Promise<AgentAccount> {
  const header = request.headers.authorization;
  const hash = agentTokenHash(typeof header === 'string' ? BEARER.exec(header)?.[1] : undefined);
  const agent = hash === null ? null : await findAgentToken(pool, hash);
  if (agent === null) throw unauthenticated();
  authenticated.set(request, agent);
  tokenHashes.set(request, hash!);
  // 이 요청의 남은 기록에 누구의, 어느 서버의 요청인지 남긴다. 공개 id만 적고 토큰이나 이름은 적지 않는다.
  request.log = request.log.child({ user: agent.publicId, device: agent.devicePublicId, via: 'agent-token' });
  return agent;
}

/** 인증을 마친 요청의 AI 팀원 계정. 인증을 거치지 않은 요청이면 401로 거절한다(인증을 빠뜨린 경로가 열리지 않게). */
export function agentOf(request: FastifyRequest): AgentAccount {
  const agent = authenticated.get(request);
  if (agent === undefined) throw unauthenticated();
  return agent;
}

/** 인증을 마친 요청의 토큰 지문. 요청의 본문이나 주소에서 온 값이 아니라 Authorization 헤더에서 계산한 값이다. */
export function tokenHashOf(request: FastifyRequest): Buffer {
  const hash = tokenHashes.get(request);
  if (hash === undefined) throw unauthenticated();
  return hash;
}
