import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newToken, sessionCookies, tokenHash } from '../src/auth/session.js';
import { loadConfig } from '../src/config.js';

const env = {
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: 'secret-value',
  MANDU_SESSION_SECRET: 'session-secret-value-of-32-chars!',
};
const SECRET = env.MANDU_SESSION_SECRET;

describe('sessionCookies', () => {
  it('https에서는 __Host- 쿠키를 Secure, Path=/로 낸다', () => {
    const cookies = sessionCookies(loadConfig(env));
    expect(cookies.session).toBe('__Host-mandu_session');
    expect(cookies.login).toBe('__Host-mandu_login');
    expect(cookies.options(600)).toEqual({ httpOnly: true, sameSite: 'lax', secure: true, path: '/', maxAge: 600 });
    // __Host- 쿠키는 경로를 좁히면 브라우저가 버리므로 요청한 경로를 무시한다.
    expect(cookies.options(600, '/auth').path).toBe('/');
  });

  it('이 컴퓨터의 http 시험 환경에서는 Secure 없이 내고 로그인 쿠키의 경로를 좁힌다', () => {
    const cookies = sessionCookies(loadConfig({ ...env, MANDU_ALLOW_INSECURE_HTTP: '1', MANDU_PUBLIC_URL: 'http://127.0.0.1:53000' }));
    expect(cookies.session).toBe('mandu_session');
    expect(cookies.options(600)).toEqual({ httpOnly: true, sameSite: 'lax', secure: false, path: '/', maxAge: 600 });
    expect(cookies.options(600, '/auth').path).toBe('/auth');
  });
});

describe('세션 값과 지문', () => {
  it('새 값은 매번 다르고 256비트 길이다', () => {
    const values = new Set(Array.from({ length: 50 }, () => newToken()));
    expect(values.size).toBe(50);
    for (const value of values) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('지문은 32바이트이고 같은 값이면 같다', () => {
    const token = newToken();
    const hash = tokenHash(SECRET, token);
    expect(hash).toHaveLength(32);
    expect(tokenHash(SECRET, token)).toEqual(hash);
    expect(tokenHash(SECRET, newToken())).not.toEqual(hash);
    expect(hash!.toString('utf8')).not.toContain(token);
  });

  it('지문은 서버 비밀값에 묶인다. DB에 행을 직접 넣어도 맞는 쿠키 값을 만들 수 없다', () => {
    const token = newToken();
    const plain = createHash('sha256').update(token, 'utf8').digest();
    expect(tokenHash(SECRET, token)).not.toEqual(plain);
    expect(tokenHash('another-session-secret-of-32-chars', token)).not.toEqual(tokenHash(SECRET, token));
  });

  it.each([undefined, '', 'x', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}!`, `${'a'.repeat(42)} `, 'a'.repeat(5000)])(
    '형식이 다른 값 %j는 조회하지 않는다',
    (value) => {
      expect(tokenHash(SECRET, value)).toBeNull();
    },
  );
});
