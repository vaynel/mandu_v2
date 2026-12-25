import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseEnrollCodeArgs } from '../src/device-command.js';
import { enrollmentCodeHash, newEnrollmentCode, parseTokenHash } from '../src/devices.js';
import { parseIssueArgs, UsageError } from '../src/token-command.js';
import { agentTokenHash, newAgentToken } from '../src/tokens.js';

describe('등록 코드의 모양과 지문', () => {
  it('알아볼 수 있는 접두 뒤에 256비트의 무작위 값을 붙이고, 만들 때마다 다르다. 토큰과 섞이지 않는다', () => {
    const codes = new Set(Array.from({ length: 50 }, () => newEnrollmentCode()));
    expect(codes.size).toBe(50);
    for (const code of codes) {
      expect(code).toMatch(/^mandu_enr_[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(code.slice('mandu_enr_'.length), 'base64url')).toHaveLength(32);
      // 코드를 토큰 자리에 넣어도, 토큰을 코드 자리에 넣어도 지문을 만들지 않는다.
      expect(agentTokenHash(code)).toBeNull();
    }
    expect(enrollmentCodeHash(newAgentToken())).toBeNull();
  });

  it('지문은 코드의 SHA-256이고, 형식이 다르면 만들지 않는다', () => {
    const code = newEnrollmentCode();
    expect(enrollmentCodeHash(code)!.equals(createHash('sha256').update(code).digest())).toBe(true);
    for (const value of [undefined, '', 'mandu_enr_', code.slice(10), `${code}a`, code.slice(0, -1), ` ${code}`, `${code}\n`, code.toUpperCase()]) {
      expect(enrollmentCodeHash(value), String(value)).toBeNull();
    }
  });
});

describe('새 서버가 보낸 토큰 지문', () => {
  it('SHA-256을 base64url로 적은 43자만 받고, 같은 지문을 적는 방법은 하나뿐이다', () => {
    const digest = createHash('sha256').update(newAgentToken()).digest();
    const text = digest.toString('base64url');
    expect(parseTokenHash(text)!.equals(digest)).toBe(true);
    for (const value of [undefined, '', text.slice(1), `${text}A`, `${text}=`, digest.toString('hex'), digest.toString('base64'), newAgentToken(), text.replace(/.$/, '!')]) {
      expect(parseTokenHash(value), String(value)).toBeNull();
    }
    // 마지막 글자의 남는 비트만 다른 글은 같은 바이트로 풀리므로 받지 않는다.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const twin = text.slice(0, -1) + alphabet[alphabet.indexOf(text.at(-1)!) + 1];
    expect(Buffer.from(twin, 'base64url').equals(digest)).toBe(true);
    expect(parseTokenHash(twin)).toBeNull();
  });
});

describe('운영자 명령의 인수', () => {
  it('enroll-code는 새 서버의 이름과 다시 붙일 서버 가운데 하나만 받는다', () => {
    expect(parseEnrollCodeArgs(['claude', '--name', 'dev3'])).toEqual({ account: 'claude', target: { name: 'dev3' } });
    expect(parseEnrollCodeArgs(['claude', '--device', 'dev3', '--out', '/tmp/code'])).toEqual({ account: 'claude', target: { device: 'dev3' }, out: '/tmp/code' });
    for (const args of [[], ['--name', 'dev3'], ['claude'], ['claude', '--name', 'a', '--device', 'b'], ['claude', '--name'], ['claude', '--name', 'a', '--out', 'relative'], ['claude', '--code', 'x']]) {
      expect(() => parseEnrollCodeArgs(args), args.join(' ')).toThrow(UsageError);
    }
  });

  it('잘못 붙여 넣은 값을 오류 글에 싣지 않는다', () => {
    const code = newEnrollmentCode();
    for (const args of [['claude', code], ['claude', '--code', code], ['claude', '--name', 'dev3', code]]) {
      let message = '';
      try {
        parseEnrollCodeArgs(args);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('mandu_enr_');
    }
  });

  it('token issue는 토큰을 붙일 서버의 이름을 받는다', () => {
    expect(parseIssueArgs(['claude', '--device', 'dev3', '--out', '/tmp/t', '--replace'])).toEqual({ account: 'claude', device: 'dev3', out: '/tmp/t', replace: true });
    expect(() => parseIssueArgs(['claude', '--device'])).toThrow(UsageError);
  });
});
