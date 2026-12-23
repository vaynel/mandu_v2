import { REQUEST_ACTIONS, SUCCESS_ACTIONS } from './generated/actions.js';
import type { ManduMessage, ManduRequest, ManduSuccess, Scope } from './generated/types.js';
import { type ValidationError, type Validator, validators } from './generated/validate.js';

export type * from './generated/types.js';
export { REQUEST_ACTIONS, SUCCESS_ACTIONS };

export type RequestAction = (typeof REQUEST_ACTIONS)[number];
export type SuccessAction = (typeof SUCCESS_ACTIONS)[number];
export type RequestOf<A extends RequestAction> = Extract<ManduRequest, { action: A }>;
export type SuccessOf<A extends SuccessAction> = Extract<ManduSuccess, { action: A }>;

/** 메시지에서 계약과 어긋난 한 곳. path는 JSON Pointer이며 입력값은 싣지 않는다. */
export interface ContractIssue {
  path: string;
  message: string;
}

export class ContractError extends Error {
  readonly issues: readonly ContractIssue[];

  constructor(issues: readonly ContractIssue[]) {
    super(`Message does not match the Mandu contract: ${issues.map((issue) => `${issue.path || '/'} ${issue.message}`).join('; ')}`);
    this.name = 'ContractError';
    this.issues = issues;
  }
}

/**
 * 받은 값이 공유 계약의 요청, 성공 응답, 오류 중 하나인지 검사한다.
 * 맞으면 같은 값을 타입만 좁혀 돌려주고, 아니면 ContractError를 던진다.
 * 형식만 확인한다. 권한, 버전 충돌과 재전송 여부는 서버가 따로 확인해야 한다.
 */
export function parseMessage(value: unknown): ManduMessage {
  const validate = selectValidator(value);
  if (validate(value)) return value as ManduMessage;
  throw new ContractError(toIssues(validate.errors ?? []));
}

/**
 * 종료 보고와 그 응답이 재배정 조건에 맞는지 확인한다.
 * 재배정을 허용한 응답은 접수된 `confirmed` 보고에만 붙을 수 있다.
 */
export function matchesTermination(request: ManduMessage, response: ManduMessage): boolean {
  if (!isRequest(request, 'report_termination') || !isSuccess(response, 'report_termination')) return false;
  const { accepted, reassignable } = response.result;
  return !reassignable || (accepted && request.params.status === 'confirmed');
}

/**
 * 검수 제출이 앞선 맥락 점검과 이어지는지 확인한다.
 * 두 메시지의 내용만 대조한다. 현재 권한과 점검 결과의 재사용 여부는 서버가 따로 확인해야 한다.
 */
export function matchesReview(check: { request: ManduMessage; response: ManduMessage }, submission: ManduMessage): boolean {
  const { request, response } = check;
  if (!isRequest(request, 'check_context') || !isSuccess(response, 'check_context') || !isRequest(submission, 'submit_review')) {
    return false;
  }
  const { target } = request.params;
  const { params } = submission;
  return (
    response.result.verdict === 'pass' &&
    response.result.checkId !== undefined &&
    response.result.checkId === params.checkId &&
    sameScope(request.scope, submission.scope) &&
    request.contextVersion === submission.contextVersion &&
    request.params.action === 'review' &&
    target.kind === 'artifact' &&
    target.ref === params.artifactId &&
    target.version === params.artifactVersion &&
    response.result.version === submission.update.expectedVersion &&
    request.update.operationId !== submission.update.operationId
  );
}

function isRequest<A extends RequestAction>(message: ManduMessage, action: A): message is RequestOf<A> {
  return message.kind === 'request' && message.action === action;
}

function isSuccess<A extends SuccessAction>(message: ManduMessage, action: A): message is SuccessOf<A> {
  return message.kind === 'success' && message.action === action;
}

function sameScope(a: Scope, b: Scope): boolean {
  return a.taskId === b.taskId && a.stepId === b.stepId && a.sessionId === b.sessionId;
}

/** kind와 action으로 검증기 하나를 고른다. 고를 수 없으면 그 이유만 담아 거절한다. */
function selectValidator(value: unknown): Validator {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ContractError([{ path: '', message: 'must be an object' }]);
  }
  const { kind, action } = value as { kind?: unknown; action?: unknown };
  if (kind === 'error') return validators.error;
  if (kind !== 'request' && kind !== 'success') {
    throw new ContractError([
      kind === undefined
        ? { path: '', message: "must have required property 'kind'" }
        : { path: '/kind', message: 'must be "request", "success" or "error"' },
    ]);
  }
  if (action === undefined) throw new ContractError([{ path: '', message: "must have required property 'action'" }]);
  const table = validators[kind];
  const validate = typeof action === 'string' && Object.hasOwn(table, action) ? table[action] : undefined;
  if (validate === undefined) {
    throw new ContractError([{ path: '/action', message: `unknown ${kind} action ${label(action)}` }]);
  }
  return validate;
}

function toIssues(errors: readonly ValidationError[]): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const seen = new Set<string>();
  for (const error of errors) {
    // 조건 분기(if)의 요약 오류는 실제 원인과 같은 위치를 한 번 더 가리킬 뿐이다.
    if (error.keyword === 'if') continue;
    let message = error.message ?? `must satisfy "${error.keyword}"`;
    if (error.keyword === 'additionalProperties') message += `: ${label(error.params.additionalProperty)}`;
    const key = `${error.instancePath}\n${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ path: error.instancePath, message });
  }
  return issues.length > 0 ? issues : [{ path: '', message: 'must match the contract' }];
}

/** 호출자가 보낸 이름을 사유에 실을 때 길이를 제한한다. */
function label(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value.length > 64 ? `${value.slice(0, 64)}…` : value) : `of type ${typeof value}`;
}
