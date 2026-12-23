import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/* 공유 스키마의 예시와, 예시를 한 군데씩 바꾼 메시지 목록.
   TypeScript 검증기와 Python 검사(scripts/check_contracts.py)가 같은 목록으로 판정을 대조한다. */

export type Json = Record<string, any>;

export interface Example {
  request: Json;
  response: Json;
}

export interface Case {
  name: string;
  message: unknown;
  valid: boolean;
}

const CONTRACTS = new URL('../../../docs/contracts/', import.meta.url);

export function readExample(name: 'check-context' | 'submit-review' | 'report-termination'): Example {
  const path = fileURLToPath(new URL(`${name}.example.json`, CONTRACTS));
  return JSON.parse(readFileSync(path, 'utf8')) as Example;
}

function changed(base: Json, edit: (draft: Json) => void): Json {
  const draft = structuredClone(base);
  edit(draft);
  return draft;
}

const OTHER_ID = '758ffd62-05a8-406b-8058-02f3111518e2';

export function buildCases(): Case[] {
  const check = readExample('check-context');
  const review = readExample('submit-review');
  const report = readExample('report-termination');
  const cases: Case[] = [];
  const add = (name: string, message: unknown, valid: boolean) => cases.push({ name, message, valid });

  // 1. 정상 예시 3쌍
  for (const [label, example] of [['맥락 점검', check], ['검수 제출', review], ['종료 보고', report]] as const) {
    add(`${label} 요청 예시`, example.request, true);
    add(`${label} 응답 예시`, example.response, true);
  }

  // 2. 종료를 확인하지 못한 보고: 마지막 관찰 시각만 허용
  for (const status of ['failed', 'unknown']) {
    const base = changed(report.request, (d) => { d.params.status = status; });
    add(`종료 ${status}: 관찰 시각만 있으면 허용`, base, true);
    add(`종료 ${status}: 관찰 시각 누락`, changed(base, (d) => { delete d.params.observedAt; }), false);
    add(`종료 ${status}: 관찰 시각 형식 오류`, changed(base, (d) => { d.params.observedAt = 'yesterday'; }), false);
    add(`종료 ${status}: 종료 시각을 함께 보냄`, changed(base, (d) => { d.params.terminatedAt = d.params.observedAt; }), false);
  }

  // 3. 종료를 확인한 보고: 종료 시각, 하위 작업 종료 확인, 방식별 증빙
  const confirmed = changed(report.request, (d) => {
    d.params.status = 'confirmed';
    d.params.childrenTerminated = 'confirmed';
    d.params.evidence = { method: 'exit_code', detail: 'Process exited', exitCode: 0 };
    d.params.terminatedAt = d.params.observedAt;
    delete d.params.observedAt;
  });
  add('종료 확인: 종료 시각 없이 관찰 시각만 보냄', changed(confirmed, (d) => {
    d.params.observedAt = d.params.terminatedAt;
    delete d.params.terminatedAt;
  }), false);
  for (const code of [0, 1, null, '0']) {
    add(`종료 확인: exitCode=${JSON.stringify(code)}`, changed(confirmed, (d) => { d.params.evidence.exitCode = code; }), typeof code === 'number');
  }
  add('종료 확인: exit_code 방식인데 exitCode 누락', changed(confirmed, (d) => { delete d.params.evidence.exitCode; }), false);
  add('종료 확인: 증빙 누락', changed(confirmed, (d) => { delete d.params.evidence; }), false);
  add('종료 확인: 증빙 설명 누락', changed(confirmed, (d) => { delete d.params.evidence.detail; }), false);
  const watcher = changed(confirmed, (d) => { d.params.evidence = { method: 'watcher', detail: 'Process exited' }; });
  add('종료 확인: watcher 방식은 exitCode 없이 허용', watcher, true);
  for (const children of ['remaining', 'unknown']) {
    add(`종료 확인: 하위 작업 ${children}`, changed(watcher, (d) => { d.params.childrenTerminated = children; }), false);
  }

  // 4. 접수하지 않은 보고로는 재배정할 수 없음
  for (const accepted of [true, false]) {
    for (const reassignable of [true, false]) {
      add(`종료 응답: accepted=${accepted}, reassignable=${reassignable}`, changed(report.response, (d) => {
        d.result.accepted = accepted;
        d.result.reassignable = reassignable;
      }), accepted || !reassignable);
    }
  }

  // 5. 점검 참조(checkId)는 pass일 때만 있고, pass면 반드시 있음
  for (const verdict of ['pass', 'human', 'reread', 'handoff']) {
    add(`점검 응답 ${verdict}: checkId 있음`, changed(check.response, (d) => { d.result.verdict = verdict; }), verdict === 'pass');
    add(`점검 응답 ${verdict}: checkId 없음`, changed(check.response, (d) => {
      d.result.verdict = verdict;
      delete d.result.checkId;
    }), verdict !== 'pass');
  }

  // 6. 검수 전 점검은 산출물을 가리켜야 하고, 검수 제출에는 점검 참조가 필요
  add('검수 점검: 대상 종류가 file', changed(check.request, (d) => { d.params.target.kind = 'file'; }), false);
  add('검수 점검: 대상 참조가 UUID가 아님', changed(check.request, (d) => { d.params.target.ref = 'other'; }), false);
  add('검수 점검: 대상 버전이 문자열', changed(check.request, (d) => { d.params.target.version = '3'; }), false);
  add('검수 제출: checkId 누락', changed(review.request, (d) => { delete d.params.checkId; }), false);
  add('검수 제출: 산출물 참조 누락', changed(review.request, (d) => { delete d.params.artifactId; }), false);
  add('검수 제출: 산출물 버전 누락', changed(review.request, (d) => { delete d.params.artifactVersion; }), false);

  // 7. 형식은 맞지만 앞선 점검과 어긋난 검수 제출 (형식 검사는 통과, 연결 검사에서 거절)
  for (const [name, edit] of Object.entries(reviewMismatches())) {
    add(`검수 제출 형식: ${name}`, changed(review.request, edit), true);
  }

  // 8. 공통 형식
  add('객체가 아님: null', null, false);
  add('객체가 아님: 문자열', 'request', false);
  add('객체가 아님: 배열', [check.request], false);
  add('kind 누락', changed(check.request, (d) => { delete d.kind; }), false);
  add('없는 동작', changed(check.request, (d) => { d.action = 'delete_project'; }), false);
  for (const inherited of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    add(`객체에 원래 있는 이름을 동작으로 보냄: ${inherited}`, changed(check.request, (d) => { d.action = inherited; }), false);
  }
  add('동작이 문자열이 아님', changed(check.request, (d) => { d.action = ['check_context']; }), false);
  add('정의하지 않은 필드', changed(review.request, (d) => { d.projectId = OTHER_ID; }), false);
  add('정의하지 않은 내부 필드', changed(review.request, (d) => { d.params.approved = true; }), false);
  add('대문자 UUID', changed(review.request, (d) => { d.scope.taskId = String(d.scope.taskId).toUpperCase(); }), false);
  add('버전 0', changed(review.request, (d) => { d.contextVersion = 0; }), false);
  add('소수 버전', changed(review.request, (d) => { d.update.expectedVersion = 8.5; }), false);
  add('빈 문자열', changed(review.request, (d) => { d.params.summary = ''; }), false);
  add('요청에 응답 필드', changed(review.request, (d) => { d.result = review.response.result; }), false);
  add('오류 응답', { kind: 'error', code: 'version_conflict', message: '다른 변경이 먼저 저장됨', currentVersion: 9 }, true);
  add('없는 오류 코드', { kind: 'error', code: 'teapot', message: '?' }, false);
  add('업무 등록 요청', {
    kind: 'request',
    action: 'create_task',
    update: { operationId: OTHER_ID, expectedVersion: 0 },
    params: { projectId: OTHER_ID, title: '초대 만료 정책 변경' },
  }, true);
  add('업무 등록 요청: 예상 버전이 0이 아님', {
    kind: 'request',
    action: 'create_task',
    update: { operationId: OTHER_ID, expectedVersion: 1 },
    params: { projectId: OTHER_ID, title: '초대 만료 정책 변경' },
  }, false);

  // 9. 날짜와 시각 형식
  const schedule = {
    kind: 'request',
    action: 'update_task',
    update: { operationId: OTHER_ID, expectedVersion: 3 },
    params: { taskId: OTHER_ID, status: 'active', start: '2026-12-23', due: null },
  };
  add('일정 변경 요청', schedule, true);
  add('일정 변경: 없는 날짜', changed(schedule, (d) => { d.params.start = '2026-02-30'; }), false);
  add('일정 변경: 날짜에 시각을 붙임', changed(schedule, (d) => { d.params.due = '2026-12-31T00:00:00Z'; }), false);
  add('일정 변경: 취소 상태로는 바꿀 수 없음', changed(schedule, (d) => { d.params.status = 'canceled'; }), false);
  add('종료 보고: 시간대 없는 시각', changed(report.request, (d) => { d.params.observedAt = '2026-12-22T10:02:00'; }), false);
  add('종료 보고: UTC 시각', changed(report.request, (d) => { d.params.observedAt = '2026-12-22T01:02:00Z'; }), true);

  return cases;
}

/** 검수 제출을 앞선 점검과 어긋나게 만드는 변형. 모두 형식은 유효하다. */
export function reviewMismatches(): Record<string, (draft: Json) => void> {
  return {
    '다른 세션': (d) => { d.scope.sessionId = OTHER_ID; },
    '다른 단계': (d) => { d.scope.stepId = OTHER_ID; },
    '다른 업무': (d) => { d.scope.taskId = OTHER_ID; },
    '다른 점검 참조': (d) => { d.params.checkId = OTHER_ID; },
    '다른 산출물': (d) => { d.params.artifactId = OTHER_ID; },
    '다른 산출물 버전': (d) => { d.params.artifactVersion = 4; },
    '점검 전 단계 버전': (d) => { d.update.expectedVersion = 7; },
    '다른 맥락 버전': (d) => { d.contextVersion = 5; },
    '점검과 같은 요청 번호': (d) => { d.update.operationId = '73ea3f12-2482-40ae-8fa8-dd27aa25a6e2'; },
  };
}
