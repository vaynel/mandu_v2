// 자동 생성 파일. 직접 고치지 않는다.
// 원본: docs/contracts/mandu-v1.schema.json · 생성: npm run generate

/** 요청으로 보낼 수 있는 동작. 순서는 스키마의 정의 순서와 같다. */
export const REQUEST_ACTIONS = [
  'tasks',
  'create_task',
  'update_task',
  'answer',
  'hello',
  'changes',
  'state',
  'claim',
  'renew',
  'event',
  'report_termination',
  'upload',
  'upload_complete',
  'list_tasks',
  'connect_task',
  'get_context',
  'check_context',
  'report_progress',
  'request_decision',
  'get_decision',
  'submit_review',
  'disconnect_task',
] as const;

/** 성공 응답이 올 수 있는 동작. */
export const SUCCESS_ACTIONS = [
  'tasks',
  'create_task',
  'update_task',
  'answer',
  'hello',
  'changes',
  'state',
  'claim',
  'renew',
  'event',
  'report_termination',
  'upload',
  'upload_complete',
  'list_tasks',
  'connect_task',
  'get_context',
  'check_context',
  'report_progress',
  'request_decision',
  'get_decision',
  'submit_review',
  'disconnect_task',
] as const;
