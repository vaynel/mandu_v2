import { chmodSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, defaultTokenFile, loadConfig, parseOrigin, readToken, redact } from '../src/config.js';

const TOKEN = `mandu_agt_${'A'.repeat(43)}`;
const dir = mkdtempSync(join(tmpdir(), 'mandu-worker-config-'));
let count = 0;

function tokenFile(content: string, mode: number): string {
  const path = join(dir, `token-${count++}`);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

describe('loadConfig', () => {
  const base = { MANDU_URL: 'https://mandu.example', MANDU_TOKEN_FILE: '/home/me/.config/mandu/agent.token' };

  it('https 주소와 절대 경로를 받는다', () => {
    expect(loadConfig(base)).toEqual({ origin: 'https://mandu.example', tokenFile: base.MANDU_TOKEN_FILE });
    expect(loadConfig({ ...base, MANDU_URL: 'https://mandu.example/' }).origin).toBe('https://mandu.example');
  });

  it('http 주소는 거절하고, 로컬 개발의 127.0.0.1과 localhost만 받는다', () => {
    expect(() => loadConfig({ ...base, MANDU_URL: 'http://mandu.example' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, MANDU_URL: 'http://127.0.0.1.example.com' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, MANDU_URL: 'http://192.168.0.10:3000' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, MANDU_URL: 'ftp://mandu.example' })).toThrow(ConfigError);
    expect(loadConfig({ ...base, MANDU_URL: 'http://127.0.0.1:3000' }).origin).toBe('http://127.0.0.1:3000');
    expect(loadConfig({ ...base, MANDU_URL: 'http://localhost:3000' }).origin).toBe('http://localhost:3000');
  });

  it('주소에 경로, 질의 값, 계정 정보가 붙어 있으면 거절한다', () => {
    for (const url of ['https://mandu.example/api', 'https://mandu.example/?token=x', 'https://user:pw@mandu.example', 'https://mandu.example/#x', 'not a url']) {
      expect(() => loadConfig({ ...base, MANDU_URL: url }), url).toThrow(ConfigError);
    }
  });

  it('토큰 파일의 상대 경로는 거절한다', () => {
    expect(() => loadConfig({ ...base, MANDU_TOKEN_FILE: 'agent.token' })).toThrow(/절대 경로/);
    expect(() => loadConfig({ ...base, MANDU_TOKEN_FILE: './agent.token' })).toThrow(/절대 경로/);
    expect(() => loadConfig({ ...base, MANDU_TOKEN_FILE: '~/agent.token' })).toThrow(/절대 경로/);
  });

  it('값이 없으면 시작하지 않고, 오류 글에 설정의 값을 싣지 않는다', () => {
    expect(() => loadConfig({ MANDU_TOKEN_FILE: base.MANDU_TOKEN_FILE })).toThrow(/MANDU_URL/);
    expect(() => loadConfig({ MANDU_URL: base.MANDU_URL })).toThrow(/MANDU_TOKEN_FILE/);
    const secretUrl = 'http://secret-host.example/path?token=abc';
    try {
      loadConfig({ ...base, MANDU_URL: secretUrl });
      throw new Error('거절되지 않음');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain('secret-host');
      expect((error as Error).message).not.toContain('abc');
    }
  });
});

describe('readToken', () => {
  it('본인만 읽는 파일의 토큰을 읽고, 끝의 줄바꿈은 뗀다', async () => {
    expect(await readToken(tokenFile(`${TOKEN}\n`, 0o600))).toBe(TOKEN);
    expect(await readToken(tokenFile(TOKEN, 0o400))).toBe(TOKEN);
  });

  it.each([0o644, 0o640, 0o604, 0o660])('권한이 %o이면 거절한다', async (mode) => {
    await expect(readToken(tokenFile(TOKEN, mode))).rejects.toThrow(/0600/);
  });

  it('형식이 토큰이 아니면 거절하고, 오류 글에 파일의 내용을 싣지 않는다', async () => {
    for (const content of ['', 'hello', `mandu_agt_${'A'.repeat(42)}`, `mandu_agt_${'A'.repeat(44)}`, `mandu_agt_${'A'.repeat(42)}!`, `Bearer ${TOKEN}`, `${TOKEN}\n${TOKEN}`, 'x'.repeat(5000)]) {
      const failed = await readToken(tokenFile(content, 0o600)).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed, content.slice(0, 20)).toBeInstanceOf(ConfigError);
      if (content !== '') expect((failed as Error).message).not.toContain(content.slice(0, 20));
    }
  });

  it('없는 파일, 폴더, 심볼릭 링크는 거절한다', async () => {
    await expect(readToken(join(dir, 'missing'))).rejects.toThrow(ConfigError);
    await expect(readToken(dir)).rejects.toThrow(ConfigError);
    const link = join(dir, 'link');
    symlinkSync(tokenFile(TOKEN, 0o600), link);
    await expect(readToken(link)).rejects.toThrow(ConfigError);
  });

  it('호출마다 다시 읽어, 교체 발급한 토큰을 따라간다', async () => {
    const path = tokenFile(TOKEN, 0o600);
    expect(await readToken(path)).toBe(TOKEN);
    const next = `mandu_agt_${'B'.repeat(43)}`;
    writeFileSync(path, next);
    expect(await readToken(path)).toBe(next);
  });
});

describe('redact', () => {
  it('글에 든 토큰 모양의 값을 가린다', () => {
    expect(redact(`오류: ${TOKEN} 끝`)).toBe('오류: mandu_agt_[가림] 끝');
    expect(redact('토큰 없음')).toBe('토큰 없음');
  });

  it('등록 코드 모양의 값도 가린다', () => {
    expect(redact(`받은 값 mandu_enr_${'C'.repeat(43)} 과 ${TOKEN}`)).toBe('받은 값 mandu_enr_[가림] 과 mandu_agt_[가림]');
  });
});

describe('주소와 토큰 파일의 기본 경로', () => {
  it('옵션으로 받은 주소도 같은 확인을 거치고, 오류 글에는 옵션의 이름만 적는다', () => {
    expect(parseOrigin('https://mandu.example/', '--url')).toBe('https://mandu.example');
    for (const url of ['http://mandu.example', 'https://user:secret-pw@mandu.example', 'https://mandu.example/?code=abc', undefined]) {
      let message = '';
      try {
        parseOrigin(url, '--url');
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toContain('--url');
      expect(message).not.toMatch(/secret-pw|code=abc|mandu\.example/);
    }
  });

  it('기본 경로는 홈 아래 Mandu 호스트별 폴더의 agent.token이다. 포트의 쌍점은 폴더 이름에 쓰지 않는다', () => {
    expect(defaultTokenFile('https://mandu.example', '/home/me')).toBe('/home/me/.config/mandu/mandu.example/agent.token');
    expect(defaultTokenFile('http://127.0.0.1:53000', '/home/me')).toBe('/home/me/.config/mandu/127.0.0.1_53000/agent.token');
  });
});
