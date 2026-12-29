import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const base = {
  MANDU_PUBLIC_URL: 'https://mandu.example',
  MANDU_OIDC_ISSUER: 'https://login.example/realms/mandu',
  MANDU_OIDC_CLIENT_ID: 'mandu-web',
  MANDU_OIDC_CLIENT_SECRET: 'secret-value',
  MANDU_SESSION_SECRET: 'session-secret-value-of-32-chars!',
};

describe('loadConfig', () => {
  it('필수 값만 있으면 안전한 기본값으로 채운다', () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
      allowInsecureHttp: false,
      trustProxy: false,
      sessionTtlSeconds: 8 * 60 * 60,
      logLevel: 'info',
      // API 문서는 따로 켜야 나온다.
      mockRuns: false,
      apiDocs: false,
      rateLimit: { perMinute: 600, authPerMinute: 30 },
    });
    expect(loadConfig({ ...base, MANDU_API_DOCS: '1' }).apiDocs).toBe(true);
    expect(config.publicUrl.origin).toBe('https://mandu.example');
    expect(config.oidc.issuer.href).toBe('https://login.example/realms/mandu');
  });

  it.each(Object.keys(base))('%s가 없으면 시작하지 않는다', (key) => {
    const env: Record<string, string> = { ...base };
    delete env[key];
    expect(() => loadConfig(env)).toThrow(key);
  });

  it('http 주소는 시험용 허용 값이 없으면 거절한다', () => {
    expect(() => loadConfig({ ...base, MANDU_PUBLIC_URL: 'http://mandu.example' })).toThrow(/MANDU_PUBLIC_URL/);
    expect(() => loadConfig({ ...base, MANDU_OIDC_ISSUER: 'http://login.example/realms/mandu' })).toThrow(/MANDU_OIDC_ISSUER/);
  });

  it('시험용 허용 값이 있어도 http는 이 컴퓨터 주소에만 쓸 수 있다', () => {
    const local = { ...base, MANDU_ALLOW_INSECURE_HTTP: '1', MANDU_PUBLIC_URL: 'http://127.0.0.1:53000', MANDU_OIDC_ISSUER: 'http://localhost:58080/realms/t' };
    expect(loadConfig(local).allowInsecureHttp).toBe(true);
    expect(() => loadConfig({ ...local, MANDU_PUBLIC_URL: 'http://mandu.example' })).toThrow(/MANDU_PUBLIC_URL/);
    expect(() => loadConfig({ ...local, MANDU_OIDC_ISSUER: 'http://192.168.0.10/realms/t' })).toThrow(/MANDU_OIDC_ISSUER/);
  });

  it('공개 주소에는 경로나 계정 정보를 넣을 수 없다', () => {
    expect(() => loadConfig({ ...base, MANDU_PUBLIC_URL: 'https://mandu.example/app' })).toThrow(/MANDU_PUBLIC_URL/);
    expect(() => loadConfig({ ...base, MANDU_PUBLIC_URL: 'https://user:pw@mandu.example' })).toThrow(/MANDU_PUBLIC_URL/);
    expect(() => loadConfig({ ...base, MANDU_PUBLIC_URL: 'not a url' })).toThrow(/MANDU_PUBLIC_URL/);
  });

  it('포트와 세션 시간은 범위를 벗어나면 거절한다', () => {
    expect(() => loadConfig({ ...base, MANDU_API_PORT: '70000' })).toThrow(/MANDU_API_PORT/);
    expect(() => loadConfig({ ...base, MANDU_API_PORT: 'abc' })).toThrow(/MANDU_API_PORT/);
    expect(() => loadConfig({ ...base, MANDU_SESSION_TTL_SECONDS: '30' })).toThrow(/MANDU_SESSION_TTL_SECONDS/);
    expect(() => loadConfig({ ...base, MANDU_SESSION_TTL_SECONDS: String(48 * 60 * 60) })).toThrow(/MANDU_SESSION_TTL_SECONDS/);
    expect(loadConfig({ ...base, MANDU_API_PORT: '8443', MANDU_SESSION_TTL_SECONDS: '3600' })).toMatchObject({ port: 8443, sessionTtlSeconds: 3600 });
  });

  it('세션 비밀값이 짧으면 시작하지 않는다', () => {
    expect(() => loadConfig({ ...base, MANDU_SESSION_SECRET: 'too-short' })).toThrow(/MANDU_SESSION_SECRET/);
    expect(loadConfig(base).sessionSecret).toBe('session-secret-value-of-32-chars!');
  });

  it('요청 수 제한은 환경 변수로 조정하고 범위를 벗어나면 거절한다', () => {
    const config = loadConfig({ ...base, MANDU_RATE_LIMIT_PER_MINUTE: '1200', MANDU_AUTH_RATE_LIMIT_PER_MINUTE: '10' });
    expect(config.rateLimit).toEqual({ perMinute: 1200, authPerMinute: 10, workerPerMinute: 300, workerWritePerMinute: 60, workerSignalPerMinute: 120, enrollPerMinute: 10 });
    // 워커 주소의 계정 기준 한도. 쓰기는 따로 더 낮게 둔다.
    expect(loadConfig({ ...base, MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '120', MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE: '20' }).rateLimit).toMatchObject({ workerPerMinute: 120, workerWritePerMinute: 20 });
    expect(() => loadConfig({ ...base, MANDU_WORKER_RATE_LIMIT_PER_MINUTE: '0' })).toThrow(/MANDU_WORKER_RATE_LIMIT_PER_MINUTE/);
    expect(() => loadConfig({ ...base, MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE: 'many' })).toThrow(/MANDU_WORKER_WRITE_RATE_LIMIT_PER_MINUTE/);
    expect(() => loadConfig({ ...base, MANDU_RATE_LIMIT_PER_MINUTE: '0' })).toThrow(/MANDU_RATE_LIMIT_PER_MINUTE/);
    expect(() => loadConfig({ ...base, MANDU_AUTH_RATE_LIMIT_PER_MINUTE: 'many' })).toThrow(/MANDU_AUTH_RATE_LIMIT_PER_MINUTE/);
  });

  it('화면 폴더는 화면 파일이 들어 있는 절대 경로여야 한다', () => {
    expect(loadConfig(base).webDir).toBeUndefined();
    expect(() => loadConfig({ ...base, MANDU_WEB_DIR: 'relative/dist' })).toThrow(/MANDU_WEB_DIR/);
    expect(() => loadConfig({ ...base, MANDU_WEB_DIR: '/nonexistent/mandu-web' })).toThrow(/MANDU_WEB_DIR/);
  });

  it('오류 문구에 비밀값을 싣지 않는다', () => {
    try {
      loadConfig({ ...base, MANDU_PUBLIC_URL: 'http://mandu.example' });
    } catch (error) {
      expect(String(error)).not.toContain('secret-value');
      expect(String(error)).not.toContain('session-secret');
      return;
    }
    throw new Error('거절해야 함');
  });
});
