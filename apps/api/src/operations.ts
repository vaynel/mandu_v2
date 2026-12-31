import { createHash } from 'node:crypto';
import type { Transaction } from '@mandu/db';
import { forbidden, HttpError } from './errors.js';

/* 쓰기 요청의 공통 형식과 재전송 처리.
   모든 쓰기는 요청 번호(operationId)와 대상의 예상 버전을 함께 보낸다.
   같은 번호가 다시 오면 저장한 결과를 그대로 돌려주고, 번호는 같은데 내용이 다르면 충돌로 거절한다. */

export const UUID = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

export interface Update {
  operationId: string;
  expectedVersion: number;
}

export interface WriteBody<P> {
  update: Update;
  params: P;
}

/** 쓰기 요청 본문의 스키마. 새로 만드는 요청은 예상 버전이 0이어야 한다. */
export function writeBody(kind: 'create' | 'change', params: { required?: string[]; properties?: Record<string, object> } = {}) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['update', 'params'],
    properties: {
      update: {
        type: 'object',
        additionalProperties: false,
        required: ['operationId', 'expectedVersion'],
        properties: {
          operationId: { type: 'string', pattern: UUID },
          // 버전은 DB의 정수 범위 안에서만 받는다.
          expectedVersion: kind === 'create' ? { const: 0 } : { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        },
      },
      params: { type: 'object', additionalProperties: false, required: params.required ?? [], properties: params.properties ?? {} },
    },
  } as const;
}

export interface Outcome {
  status: number;
  body: unknown;
  /** 결과가 속한 프로젝트(외부 참조). 재전송 때 지금도 구성원인지 확인한다. */
  project?: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * 쓰기 한 건을 요청 번호와 함께 처리한다. 쓰기 트랜잭션 안에서 부른다.
 * target은 경로에서 정해지는 대상(프로젝트, 초대 등)이며 내용 비교에 포함한다.
 */
export async function runOperation(
  tx: Transaction,
  update: Update,
  action: string,
  target: unknown,
  params: unknown,
  run: () => Promise<Outcome>,
): Promise<Outcome> {
  const digest = createHash('sha256').update(canonical([action, target, update.expectedVersion, params]), 'utf8').digest();
  // 같은 번호의 요청이 동시에 오면 하나씩 처리한다.
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`mandu.operation:${tx.userId}:${update.operationId}`]);

  const seen = await tx.query<{ request_digest: Buffer; result: Outcome; visible: boolean }>(
    `select o.request_digest, o.result,
            (o.project_id is null or mandu_private.is_active_member(o.project_id)) as visible
     from mandu.operations o
     where o.user_id = mandu.current_user_id() and o.operation_id = $1`,
    [update.operationId],
  );
  const previous = seen.rows[0];
  if (previous !== undefined) {
    if (!previous.request_digest.equals(digest)) {
      throw new HttpError(409, 'operation_conflict', 'This request number was already used for a different request');
    }
    // 처리한 뒤 프로젝트에서 빠졌다면 예전 결과도 돌려주지 않는다.
    if (!previous.visible) throw forbidden();
    return previous.result;
  }

  const outcome = await run();
  const stored = await tx.query(
    `insert into mandu.operations (user_id, operation_id, action, request_digest, project_id, result)
     select mandu.current_user_id(), $1, $2, $3, p.id, $5
     from (values ($4::uuid)) as scope(project) left join mandu.projects p on p.public_id = scope.project
     where scope.project is null or p.id is not null or $2 = 'accept_invitation'
     on conflict (user_id, operation_id) do nothing`,
    [update.operationId, action, digest, outcome.project ?? null, JSON.stringify({ status: outcome.status, body: outcome.body })],
  );
  // 구성원이 아닌 AI 책임자의 초대 수락은 행 보안에서 따로 확인한다.
  // 그 밖에는 사라진 범위를 개인 결과로 저장하지 않는다. 행 보안이 가린 이전 번호와 겹쳐도 전체 변경을 취소한다.
  if (stored.rowCount === 0) throw forbidden();
  return outcome;
}
