import { ManduApiError } from './client.js';
import { ConfigError } from './config.js';
import { handoffReasons } from './handoff.js';

/* 실패를 모델이 읽을 안내로 바꾼다.
   서버의 응답 본문을 그대로 옮기지 않는다. 고정된 오류 코드와 사유 낱말로만 안내를 고른다(docs/14 IN-5, LG-1).
   안내는 "무슨 일인지"와 "다음에 무엇을 할지"를 한 줄로 적는다. 다시 시도해도 되는지를 분명히 한다. */

export const SUBTASK_RULE = '같은 프로젝트에서 완료하거나 취소하지 않은 최상위 업무에만 필수 하위 업무를 추가합니다. 내가 고칠 수 있거나, 지금 나를 책임지는 프로젝트 구성원이 만든 보류되지 않은 할 일 또는 진행 중 업무여야 합니다.';

export const DECISION_DUE_GUIDE = '답변 기한은 지금보다 늦고 90일 이내인 시각으로 정해 주세요. 초와 시차(Z 또는 +09:00 등)를 포함하거나, 기한이 없으면 due_at을 빼세요.';

/** 서버의 고정된 사유 낱말마다의 안내. 표에 없는 낱말은 낱말만 알리고 다시 시도하지 말라고 안내한다. */
const REASONS: Record<string, string> = {
  'persona.unassigned': '지정된 페르소나가 없습니다. 다시 해제하지 마세요.',
  'github.unverified': 'PR을 확인하지 못했습니다. 연결된 저장소의 번호인지 확인하고 잠시 뒤 다시 시도하세요.',
  'inspection.self': '작업에 참여해 통과로 기록할 수 없습니다. 다른 검수자가 확인해야 합니다.',
  'inspection.required': '유효한 통과 검수가 필요합니다. mandu_list_inspections로 확인하세요.',
  'inspection.changed': '검수한 커밋과 다릅니다. mandu_get_context로 모든 PR을 다시 확인하세요.',
  'inspection.invalid': '완료 조건별 결과, 의견과 판단을 확인하세요. 수정이 남으면 통과할 수 없습니다.',
  'inspection.unavailable': '최신 PR을 확인하지 못했습니다. 잠시 후 다시 확인하세요. 예외 처리는 사람만 가능합니다.',
  'github.limit': '업무마다 PR을 10건까지 연결할 수 있습니다. 기존 연결을 확인하세요.',
  'session.read_only': '이 길은 읽기만 됩니다. 쓰기는 AI 팀원 토큰과 워커 주소로만 합니다. 사용자에게 설정을 확인해 달라고 알리세요.',
  'task.other_reviewer': '지정된 구성원만 이 리뷰를 판단할 수 있습니다. mandu_get_context로 확인하세요.',
  'task.reviewer_invalid': '리뷰할 사람을 지정할 수 없습니다. mandu_list_members에서 본인과 업무 책임자, 이 업무를 만들거나 작업한 AI를 제외하고 고르세요. 리뷰 필수 업무의 코드 리뷰는 사람만 가능합니다.',
  'task.gate_by_other': '자기가 만들었거나 맡았거나 넘겼거나 작업한 적이 있는 업무의 리뷰는 스스로 판단할 수 없습니다. 다른 구성원이 판단합니다. 다시 시도하지 말고 mandu_list_waiting으로 기다리세요.',
  'task.gate_by_person': '리뷰 필수 업무의 코드 리뷰는 사람이 판단합니다. 다시 시도하지 말고 기다리세요.',
  'task.approve_by_owner': '최종 승인은 프로젝트 소유자와 팀장만 합니다. 다시 시도하지 마세요.',
  'task.review_by_other': '책임자와 리뷰를 요청한 사람은 이 리뷰를 판단할 수 없습니다. 다른 사람이 판단합니다.',
  'task.reject_by_person': 'AI 팀원은 수정 요청을 반려할 수 없습니다. 팀장이나 소유자가 반려합니다.',
  'task.owner_by_person': '이미 시작한 업무라 책임자를 바꾸지 않았습니다. AI 팀원은 시작 전(할 일)인 업무의 책임자만 바꿀 수 있고, 시작한 업무의 책임자는 사람이 바꿉니다. 다시 시도하지 말고, 바꿔야 하면 사용자에게 알리세요.',
  'task.owner_locked': '시작한 리뷰 필수 업무의 책임자는 소유자와 팀장만 바꿉니다.',
  'task.owner_required': '책임자가 없어 시작할 수 없습니다. 내가 고칠 수 있는 업무면 mandu_update_task의 owner_id로 책임자를 정하고, 아니면 사용자에게 책임자를 정해 달라고 알리세요.',
  'task.owner_not_member': '책임자로 지정할 수 없는 계정입니다. 이 프로젝트의 구성원이고 정지되지 않은 계정이어야 합니다. mandu_list_members로 계정 id를 확인하세요.',
  'task.result_required': '작업 결과가 비어 있어 리뷰로 넘길 수 없습니다. mandu_report_progress로 바뀐 곳과 확인한 내용을 먼저 적으세요.',
  'task.on_hold': '보류 중인 업무입니다. 소유자나 팀장이 보류를 풀 때까지 기다리세요. mandu_get_context에서 보류 사유를 볼 수 있습니다.',
  'task.move_not_allowed': '지금 상태에서는 그렇게 옮길 수 없습니다. mandu_get_context로 상태와 지금 단계를 다시 확인하세요.',
  'task.no_changes': '바뀐 내용이 없어 저장하지 않았습니다. 같은 값을 다시 보내지 마세요.',
  'task.predecessors_open': '끝나지 않은 선행 업무가 있어 시작할 수 없습니다. mandu_get_context의 선행 업무를 확인하세요.',
  'task.subtasks_open': '끝나지 않은 하위 업무가 있어 완료할 수 없습니다.',
  'task.review_required': '리뷰가 필수인 업무입니다. 리뷰 단계를 건너뛸 수 없습니다.',
  'task.review_locked': '시작한 뒤에는 리뷰 필수 여부를 바꿀 수 없습니다.',
  'task.review_off_by_admin': '리뷰 필수는 소유자와 팀장만 끌 수 있습니다.',
  'task.request_not_needed': '직접 고칠 수 있는 업무입니다. 수정 요청 대신 mandu_update_task를 쓰세요.',
  'task.request_too_many': '이 업무에 열린 수정 요청이 한도에 닿았습니다. 더 올리지 말고 사용자에게 알리세요.',
  'task.request_closed': '이미 처리된 요청입니다. mandu_get_context로 요청의 상태를 확인하세요.',
  'task.request_invalid': '요청할 수 없는 내용입니다. 바꿀 항목을 확인하세요.',
  'task.title_invalid': '제목은 1자에서 200자여야 합니다.',
  'task.text_too_long': '글이 너무 깁니다. 목표와 완료 조건은 1만 자, 작업 결과는 2만 자까지입니다.',
  'task.priority_invalid': '우선순위는 urgent, high, normal, low 가운데 하나입니다.',
  'task.date_invalid': '날짜는 YYYY-MM-DD로 적습니다.',
  'task.dates_out_of_order': '시작일이 마감일보다 늦습니다.',
  'task.value_invalid': '받을 수 없는 값이 있습니다. 인수를 확인하세요.',
  'task.parent_not_allowed': `하위 업무를 추가하지 못했습니다. ${SUBTASK_RULE} mandu_get_context의 할 수 있는 동작을 확인하고, 추가할 수 없으면 상위 업무 담당자에게 요청하세요.`,
  'task.decision_pending': '작업이 멈춘 결정 요청의 답변을 기다리는 업무라 리뷰로 넘기거나 완료할 수 없습니다. mandu_list_waiting으로 답변을 확인하세요. 더 필요 없는 요청이면 mandu_withdraw_decision으로 거둡니다.',
  'decision.task_not_active': '결정 요청은 시작한 업무의 작업 단계에서만 올릴 수 있습니다. 시작 전이면 mandu_start_task로 먼저 시작하고, 리뷰나 승인 단계이면 판단을 기다리세요.',
  'decision.no_answerer': '이 AI 팀원을 책임지는 사람이 이 프로젝트의 구성원이 아니라 답변할 사람이 없습니다. 다시 시도하지 말고 사용자에게 알리세요.',
  'decision.too_many': '이 업무에 답변을 기다리는 결정 요청이 이미 3건입니다. 더 올리지 말고 답변을 기다리거나 필요 없는 요청을 거두세요.',
  'decision.closed': '이미 결정됐거나 거뒀거나 닫힌 요청입니다. mandu_get_context로 요청의 상태와 답변을 확인하세요.',
  'decision.not_asked': '추가 설명을 요청받은 결정 요청이 아닙니다. 답변을 기다리세요. 내용을 바꿔야 하면 거둔 뒤 새로 올립니다.',
  'decision.due_invalid': DECISION_DUE_GUIDE,
  'decision.options_invalid': '선택지는 이름이 서로 달라 보이는 2개나 3개이고, 권장안은 그 가운데 하나의 순서(1부터)여야 합니다.',
  'decision.text_required': '비어 있는 칸이 있습니다. 질문, 배경, 선택지의 이름과 영향, 사유를 모두 적으세요.',
  'decision.text_too_long': '글이 너무 깁니다. 줄여서 다시 보내세요.',
  'decision.record_too_many': '이 업무에 스스로 정한 사항이 50건입니다. 더 남기지 말고 작업 결과에 모아 적으세요.',
  'progress.task_not_active': '진행 상황은 시작한 내 업무의 작업 단계에서만 기록합니다. 시작 전이면 mandu_start_task로 먼저 시작하고, 리뷰나 승인 단계이면 판단을 기다리세요.',
  ...handoffReasons,
  'progress.text_required': '세 칸이 모두 비어 있습니다. 완료한 작업, 남은 작업, 다음 작업 가운데 하나 이상을 적으세요.',
  'progress.text_too_long': '진행 상황이 너무 깁니다. 완료한 작업과 남은 작업은 2천 자, 다음 작업은 1천 자까지입니다.',
  'document.request_required': '직접 고칠 수 없는 문서입니다. 작업 규칙, 결정 기록, 공통 규칙과 사람이 쓰거나 승인한 참고 문서는 mandu_request_document_change로 변경을 요청하세요.',
  'document.request_not_needed': '승인 없이 직접 할 수 있는 일입니다. 새 참고 문서는 mandu_create_document, AI가 쓴 참고 문서의 수정은 mandu_update_document를 쓰세요.',
  'document.request_closed': '이미 승인됐거나 반려됐거나 거둔 요청입니다. mandu_list_waiting으로 답을 확인하세요.',
  'document.request_too_many': '승인을 기다리는 문서 변경 요청이 이미 5건입니다. 더 올리지 말고 답을 기다리거나 필요 없는 요청을 거두세요.',
  'document.hidden_characters': '화면에 보이지 않는 문자가 있어 저장할 수 없습니다. 글을 다시 적으세요.',
  'document.retired': '폐지한 문서라 바꿀 수 없습니다. 필요하면 사용자에게 복원을 요청하세요.',
  'document.no_changes': '바뀐 내용이 없어 저장하지 않았습니다. 같은 값을 다시 보내지 마세요.',
  'document.kind_invalid': '문서의 종류나 동작이 맞지 않습니다. 인수를 확인하세요.',
  'document.title_required': '문서 제목이 비어 있습니다.',
  'document.title_too_long': '문서 제목은 120자까지입니다.',
  'document.body_required': '문서 내용이 비어 있습니다.',
  'document.body_too_long': '문서 내용은 2만 자까지입니다. 나눠서 등록하세요.',
  'document.reason_required': '사유가 비어 있습니다. 왜 필요한지 적으세요.',
  'document.reason_too_long': '사유는 1천 자까지입니다.',
  'document.decision_too_long': '결정 기록은 제목과 내용을 더해 500자까지입니다. 결정한 것만 짧게 적고 설명은 참고 문서로 나누세요.',
  'document.rules_too_long': '이 프로젝트의 작업 규칙이 합계 8천 자를 넘습니다. 내용을 줄이거나, 필요 없는 규칙의 폐지를 먼저 요청하세요. 설명은 참고 문서로 나눕니다.',
  'document.common_too_long': '공통 규칙이 합계 4천 자를 넘습니다. 내용을 줄이거나, 필요 없는 규칙의 폐지를 먼저 요청하세요.',
  'document.too_many': '이 종류의 문서가 한도에 닿았습니다(작업 규칙 20건, 공통 규칙 10건, 참고 문서 200건). 있는 문서를 고치거나 사용자에게 정리를 요청하세요.',
  'file.type_not_allowed': 'PNG, JPEG, WebP 그림만 붙일 수 있습니다.',
  'file.too_large': '그림은 한 장에 5MB까지입니다.',
  'file.too_many': '한 업무에 그림은 20장까지입니다. 더 올리지 말고 사용자에게 알리세요.',
  'file.name_invalid': '파일 이름을 쓸 수 없습니다. name을 다른 이름으로 주세요.',
  'file.invalid': '파일을 읽지 못했습니다. 비어 있지 않은 그림 파일인지 확인하세요.',
};

export interface Failure {
  /** 서버의 오류 코드, 또는 도구가 붙인 코드(`unreachable`, `config`, `local`, `internal`). */
  code: string;
  /** 서버의 고정된 사유 낱말. 없으면 null. */
  reason: string | null;
  /** 모델이 읽을 한국어 안내 한 줄. */
  message: string;
  retry_after_seconds: number | null;
  /** 같은 호출을 그대로 다시 해도 되는지. */
  retry: 'no' | 'after_reread' | 'later';
}

/** 도구가 스스로 거절할 때 쓰는 오류(파일이 없음, 그림이 아님 등). 글은 그대로 모델에 보인다. */
export class LocalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalError';
  }
}

export type OperationKind = 'read' | 'write' | 'upload' | 'persona';

export function explain(error: unknown, kind: OperationKind): Failure {
  if (error instanceof LocalError) return { code: 'local', reason: null, message: error.message, retry: 'no', retry_after_seconds: null };
  if (error instanceof ConfigError) {
    return { code: 'config', reason: null, message: `${error.message} 다시 시도하지 말고 사용자에게 알리세요.`, retry: 'no', retry_after_seconds: null };
  }
  if (!(error instanceof ManduApiError)) {
    // 예상하지 못한 오류. 내용은 싣지 않는다.
    return { code: 'internal', reason: null, message: '도구 안에서 오류가 났습니다. 다시 시도하지 말고 사용자에게 알리세요.', retry: 'no', retry_after_seconds: null };
  }
  const base = { code: error.code, reason: error.reason, retry_after_seconds: error.retryAfterSeconds };
  switch (error.code) {
    case 'unauthenticated':
      return { ...base, retry: 'no', message: '토큰이 끝났거나 회수됐거나 이 서버가 끊겼습니다. 책임지는 사람이 Mandu에서 등록 코드를 만들어 이 서버를 다시 붙여야 합니다(mandu enroll). 다시 시도하지 말고 사용자에게 알리세요.' };
    case 'forbidden':
      return {
        ...base,
        retry: 'no',
        message: '없는 대상이거나 권한 밖입니다(구성원이 아닌 프로젝트, 남의 업무의 직접 수정 등). 다시 시도하지 마세요. 남의 업무를 고치려던 것이면 mandu_request_change로 수정을 요청하세요.',
      };
    case 'version_conflict':
      if (kind === 'persona') {
        return {
          ...base,
          retry: 'no',
          message: '프로젝트가 바뀌었습니다. 자동으로 다시 보내지 마세요. mandu_list_projects에서 최신 버전을 확인하고, 사용자가 현재 역할을 확인한 뒤에도 변경을 원할 때만 새 project_version으로 요청하세요.',
        };
      }
      return {
        ...base,
        retry: 'after_reread',
        message: '그사이 다른 사람이 이 업무나 문서를 바꿨습니다. 같은 인수로 다시 보내지 마세요. mandu_get_context로(문서면 mandu_get_document로) 다시 읽고 달라진 내용을 확인해, 여전히 필요한지 판단한 뒤 새 version으로 한 번만 호출하세요.',
      };
    case 'operation_conflict':
      return { ...base, retry: 'no', message: '같은 요청 번호가 다른 내용으로 이미 쓰였습니다. 도구의 오류입니다. 사용자에게 알리세요.' };
    case 'rate_limited':
      return {
        ...base,
        retry: 'later',
        message: `요청이 너무 많습니다. ${error.retryAfterSeconds ?? 60}초 뒤에 한 번만 다시 하세요. 계속 막히면 멈추고 사용자에게 알리세요.`,
      };
    case 'too_large':
      return { ...base, retry: 'no', message: '보낸 내용이 너무 큽니다. 글을 줄이거나 그림을 5MB 아래로 줄이세요.' };
    case 'invalid_request':
      if (error.reason !== null) {
        return { ...base, retry: 'no', message: REASONS[error.reason] ?? `서버가 거절했습니다(사유: ${error.reason}). 같은 인수로 다시 시도하지 마세요.` };
      }
      return { ...base, retry: 'no', message: '서버가 요청의 형식을 받지 않았습니다. 인수의 값(id, 날짜, 글의 길이)을 확인하세요. 같은 인수로 다시 시도하지 마세요.' };
    case 'unavailable':
    case 'unreachable':
      if (kind === 'persona') {
        return { ...base, retry: 'no', message: '페르소나가 바뀌었는지 알 수 없습니다. 다시 보내지 말고 사용자에게 팀 화면의 변경 이력을 확인해 달라고 하세요.' };
      }
      if (kind === 'upload') {
        return {
          ...base,
          retry: 'after_reread',
          message: '서버의 답을 받지 못했습니다. 그림이 붙었는지 알 수 없습니다. 바로 다시 올리지 말고 mandu_get_context의 붙은 그림을 확인한 뒤, 없을 때만 다시 올리세요.',
        };
      }
      return {
        ...base,
        retry: 'later',
        message:
          kind === 'write'
            ? '서버에 닿지 못했습니다. 같은 요청 번호로 한 번 다시 보냈지만 실패했습니다. 반영됐는지는 mandu_get_context로 확인하세요. 또 실패하면 멈추고 사용자에게 알리세요.'
            : '서버에 닿지 못했습니다. 한 번 다시 시도했지만 실패했습니다. 잠시 뒤에도 실패하면 멈추고 사용자에게 알리세요.',
      };
  }
}
