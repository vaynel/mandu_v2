import { describe, expect, it } from 'vitest';
import { safeReturnTo } from '../src/auth/return-to.js';

describe('safeReturnTo', () => {
  it('한글처럼 헤더에 그대로 실을 수 없는 글자는 주소 형식으로 바꾼다', () => {
    expect(safeReturnTo('/위키/결제 정책?탭=변경안')).toBe('/%EC%9C%84%ED%82%A4/%EA%B2%B0%EC%A0%9C%20%EC%A0%95%EC%B1%85?%ED%83%AD=%EB%B3%80%EA%B2%BD%EC%95%88');
    expect(safeReturnTo('/%EC%9C%84%ED%82%A4')).toBe('/%EC%9C%84%ED%82%A4');
    // 결과는 항상 응답 헤더에 실을 수 있는 글자만 담는다.
    expect(safeReturnTo('/a/😀/b')).toMatch(/^[\x21-\x7e]+$/);
  });

  it('점 경로로 바깥을 가리켜도 같은 서비스 안의 경로로 정리된다', () => {
    expect(safeReturnTo('/a/../../b')).toBe('/b');
  });

  it.each([
    ['/', '/'],
    ['/projects', '/projects'],
    ['/projects/a?view=board&x=1#top', '/projects/a?view=board&x=1#top'],
  ])('같은 서비스 안의 경로 %s는 그대로 쓴다', (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'projects',
    'https://evil.example/',
    'http://evil.example/',
    '//evil.example/',
    '/\\evil.example/',
    '\\\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'javascript:alert(1)',
    '/.//evil.example/',
    '/a/..//evil.example/',
    ' /projects',
    `/${'a'.repeat(1100)}`,
    ['/a', '/b'],
    42,
  ])('바깥으로 나갈 수 있는 값 %j는 첫 화면으로 바꾼다', (input) => {
    expect(safeReturnTo(input)).toBe('/');
  });
});
