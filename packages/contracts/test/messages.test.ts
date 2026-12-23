import { describe, expect, it } from 'vitest';
import { ContractError, matchesReview, matchesTermination, parseMessage } from '../src/index.js';
import { buildCases, readExample, reviewMismatches, type Json } from './cases.js';

const check = readExample('check-context');
const review = readExample('submit-review');
const report = readExample('report-termination');

function issuesOf(value: unknown) {
  try {
    parseMessage(value);
  } catch (error) {
    if (error instanceof ContractError) return error.issues;
    throw error;
  }
  throw new Error('거절해야 하는 메시지를 받아들임');
}

describe('parseMessage', () => {
  it.each(buildCases().filter((c) => c.valid))('받아들임: $name', ({ message }) => {
    expect(parseMessage(message)).toBe(message);
  });

  it.each(buildCases().filter((c) => !c.valid))('거절함: $name', ({ message }) => {
    expect(() => parseMessage(message)).toThrow(ContractError);
  });

  it('정상 예시는 요청과 응답의 동작이 서로 같다', () => {
    for (const example of [check, review, report]) {
      const request = parseMessage(example.request);
      const response = parseMessage(example.response);
      expect(request.kind).toBe('request');
      expect(response.kind).toBe('success');
      expect('action' in response && response.action).toBe('action' in request && request.action);
    }
  });

  it('검수 제출에서 점검 참조가 빠지면 빠진 위치를 알려 준다', () => {
    const bad: Json = structuredClone(review.request);
    delete bad.params.checkId;
    expect(issuesOf(bad)).toEqual([{ path: '/params', message: expect.stringContaining('checkId') }]);
  });

  it('종료를 확인했다는 보고에 종료 시각이 없으면 빠진 위치를 알려 준다', () => {
    const bad: Json = structuredClone(report.request);
    bad.params.status = 'confirmed';
    bad.params.childrenTerminated = 'confirmed';
    const issues = issuesOf(bad);
    expect(issues).toContainEqual({ path: '/params', message: expect.stringContaining('terminatedAt') });
    expect(issues.every((issue) => issue.path.startsWith('/params'))).toBe(true);
  });

  it('없는 동작은 다른 동작의 형식 오류를 늘어놓지 않고 동작 이름만 지적한다', () => {
    const bad: Json = structuredClone(check.request);
    bad.action = 'delete_project';
    expect(issuesOf(bad)).toEqual([{ path: '/action', message: expect.stringContaining('delete_project') }]);
  });

  it('객체가 아닌 값은 최상위 위치를 지적한다', () => {
    expect(issuesOf(null)).toEqual([{ path: '', message: expect.any(String) }]);
  });

  it('거절 사유에 입력값 전체를 싣지 않는다', () => {
    const bad: Json = structuredClone(review.request);
    bad.params.summary = '';
    bad.params.tests = '비공개 시험 결과';
    const text = JSON.stringify(issuesOf(bad));
    expect(text).not.toContain('비공개 시험 결과');
  });
});

describe('matchesTermination', () => {
  const variants = (['unknown', 'failed', 'confirmed'] as const).flatMap((status) =>
    [true, false].map((reassignable) => ({ status, reassignable })),
  );

  it.each(variants)('종료 $status, 재배정 $reassignable', ({ status, reassignable }) => {
    const request: Json = structuredClone(report.request);
    const response: Json = structuredClone(report.response);
    request.params.status = status;
    if (status === 'confirmed') {
      request.params.childrenTerminated = 'confirmed';
      request.params.terminatedAt = request.params.observedAt;
      delete request.params.observedAt;
    }
    response.result.reassignable = reassignable;
    expect(matchesTermination(parseMessage(request), parseMessage(response))).toBe(!reassignable || status === 'confirmed');
  });

  it('종료 보고가 아닌 메시지 쌍은 근거로 인정하지 않는다', () => {
    expect(matchesTermination(parseMessage(check.request), parseMessage(report.response))).toBe(false);
    expect(matchesTermination(parseMessage(report.request), parseMessage(check.response))).toBe(false);
  });
});

describe('matchesReview', () => {
  const parsedCheck = { request: parseMessage(check.request), response: parseMessage(check.response) };

  it('예시의 검수 제출은 앞선 점검과 이어진다', () => {
    expect(matchesReview(parsedCheck, parseMessage(review.request))).toBe(true);
  });

  it.each(Object.entries(reviewMismatches()))('%s이면 이어지지 않는다', (_name, edit) => {
    const submission: Json = structuredClone(review.request);
    edit(submission);
    expect(matchesReview(parsedCheck, parseMessage(submission))).toBe(false);
  });

  it('pass가 아닌 점검으로는 검수를 제출할 수 없다', () => {
    const response: Json = structuredClone(check.response);
    response.result.verdict = 'human';
    delete response.result.checkId;
    const held = { request: parsedCheck.request, response: parseMessage(response) };
    expect(matchesReview(held, parseMessage(review.request))).toBe(false);
  });

  it('검수가 아닌 동작의 점검으로는 검수를 제출할 수 없다', () => {
    const request: Json = structuredClone(check.request);
    request.params.action = 'progress';
    const other = { request: parseMessage(request), response: parsedCheck.response };
    expect(matchesReview(other, parseMessage(review.request))).toBe(false);
  });
});
