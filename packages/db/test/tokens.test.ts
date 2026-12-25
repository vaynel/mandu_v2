import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIssueArgs, UsageError } from '../src/token-command.js';
import { agentTokenHash, newAgentToken, writeAgentTokenFile } from '../src/tokens.js';

describe('AI 팀원 토큰의 모양과 지문', () => {
  it('알아볼 수 있는 접두 뒤에 256비트의 무작위 값을 붙이고, 만들 때마다 다르다', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newAgentToken()));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^mandu_agt_[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token.slice('mandu_agt_'.length), 'base64url')).toHaveLength(32);
    }
  });

  it('지문은 토큰의 SHA-256이고, 형식이 다르면 만들지 않는다', () => {
    const token = newAgentToken();
    expect(agentTokenHash(token)!.equals(createHash('sha256').update(token).digest())).toBe(true);
    for (const value of [undefined, '', 'mandu_agt_', token.slice(10), `${token}a`, token.slice(0, -1), ` ${token}`, `${token}\n`, token.toUpperCase(), `mandu_agent_${token.slice(10)}`]) {
      expect(agentTokenHash(value), String(value)).toBeNull();
    }
  });
});

describe('토큰 파일', () => {
  it('본인만 읽는 파일로 쓰고, 폴더가 없으면 본인만 들어가는 폴더로 만든다', async () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'mandu-token-test-')), 'a', 'b');
    const path = join(folder, 'agent.token');
    await writeAgentTokenFile(path, 'first');
    expect(readFileSync(path, 'utf8')).toBe('first\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it('넓은 권한으로 있던 파일을 바꿔 써도 본인만 읽는 파일이 된다', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mandu-token-test-')), 'agent.token');
    writeFileSync(path, 'old', { mode: 0o644 });
    await writeAgentTokenFile(path, 'second');
    expect(readFileSync(path, 'utf8')).toBe('second\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('그 자리에 링크가 걸려 있어도 링크가 가리키는 파일에 쓰지 않는다', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'mandu-token-test-'));
    const target = join(folder, 'elsewhere');
    writeFileSync(target, 'untouched', { mode: 0o644 });
    const path = join(folder, 'agent.token');
    symlinkSync(target, path);
    await writeAgentTokenFile(path, 'third');
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(readFileSync(path, 'utf8')).toBe('third\n');
  });
});

describe('agent token issue의 인수', () => {
  it('계정과 옵션을 읽는다', () => {
    expect(parseIssueArgs(['claude'])).toEqual({ account: 'claude', replace: false });
    expect(parseIssueArgs(['claude', '--out', '/tmp/a.token', '--note', '메모'])).toEqual({ account: 'claude', out: '/tmp/a.token', note: '메모', replace: false });
    expect(parseIssueArgs(['claude', '--out', '/tmp/a.token', '--replace', '--note', '메모'])).toEqual({ account: 'claude', out: '/tmp/a.token', note: '메모', replace: true });
  });

  it('토큰을 인수로 받는 옵션은 없다. 모르는 옵션, 값이 빠진 옵션, 상대 경로는 받지 않는다', () => {
    for (const args of [[], ['--out', '/tmp/a'], ['claude', '--token', 'mandu_agt_x'], ['claude', '--out'], ['claude', '--out', 'a.token'], ['claude', 'extra'], ['claude', '--note'], ['claude', '--replace']]) {
      expect(() => parseIssueArgs(args), args.join(' ')).toThrow(UsageError);
    }
  });
});
