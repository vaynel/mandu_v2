import { describe, expect, it } from 'vitest';
import { enrollCommand, enrollmentProgress, suggestTool } from '../src/lib/agents.js';
import type { AgentDevice, MyAgent } from '../src/lib/api.js';

const device = (over: Partial<AgentDevice>): AgentDevice => ({
  id: 'd1',
  name: 'dev3',
  reportedHost: 'dev3.internal',
  clientVersion: '0.0.0',
  createdAt: '2026-12-25T00:05:00.000Z',
  lastSeenAt: '2026-12-25T00:05:00.000Z',
  disconnectedAt: null,
  state: 'live',
  tokenExpiresAt: '2027-01-24T00:05:00.000Z',
  ...over,
});
const agent = (over: Partial<MyAgent>): MyAgent => ({ id: 'a1', displayName: 'Claude', disabled: false, devices: [], enrollments: [], ...over });
// 00:00에 만든 코드(10분 뒤 끝남).
const issued = { id: 'e1', deviceName: 'dev3', expiresAt: '2026-12-25T00:10:00.000Z' };
const open = { id: 'e1', deviceName: 'dev3', deviceId: null, createdAt: '2026-12-25T00:00:00.000Z', expiresAt: issued.expiresAt };

describe('붙여 넣을 명령', () => {
  it('명령 파일을 이 Mandu에서 받아 enroll을 실행하는 한 줄이다. 등록 코드는 들어가지 않는다', () => {
    expect(enrollCommand('https://mandu.example', null)).toBe(
      'mkdir -p ~/.local/share/mandu && curl -fsS https://mandu.example/cli/mandu.mjs -o ~/.local/share/mandu/mandu.mjs && node ~/.local/share/mandu/mandu.mjs enroll --url https://mandu.example',
    );
  });

  it('다시 붙일 때는 있는 토큰 파일을 바꾸도록 --replace를 붙인다', () => {
    expect(enrollCommand('http://127.0.0.1:3711', 'a1')).toMatch(/ enroll --url http:\/\/127\.0\.0\.1:3711 --replace --account a1$/);
  });

  it('Codex와 Antigravity는 --tool을 붙이고, AI 팀원의 이름으로 처음에 골라 둘 도구를 정한다', () => {
    expect(enrollCommand('https://mandu.example', 'a1', 'codex')).toMatch(/ enroll --url https:\/\/mandu\.example --tool codex --replace --account a1$/);
    expect(['Codex', '내 antigravity', 'Claude', '도우미'].map(suggestTool)).toEqual(['codex', 'antigravity', 'claude', null]);
  });

  it('셸이 따로 읽는 글자가 든 주소는 작은따옴표로 감싼다', () => {
    const command = enrollCommand("https://mandu.example;rm -rf '~'", null);
    expect(command).toContain(`--url 'https://mandu.example;rm -rf '\\''~'\\'''`);
    expect(command).not.toMatch(/--url https:\/\/mandu\.example;/);
  });
});

describe('만든 코드의 진행', () => {
  it('열린 목록에 있으면 기다리는 중이다', () => {
    expect(enrollmentProgress(agent({ enrollments: [open] }), issued, null)).toBe('waiting');
  });

  it('목록에서 사라졌고 그 이름의 서버가 코드를 만든 뒤에 붙었으면 붙은 것이다. 이름의 대소문자는 가리지 않는다', () => {
    expect(enrollmentProgress(agent({ devices: [device({ name: 'DEV3' })] }), issued, null)).toBe('attached');
  });

  it('코드를 만들기 전부터 있던 서버, 끊은 서버, 토큰이 끝난 서버는 붙은 것으로 보지 않는다', () => {
    expect(enrollmentProgress(agent({ devices: [device({ createdAt: '2026-12-24T23:00:00.000Z' })] }), issued, null)).toBe('gone');
    expect(enrollmentProgress(agent({ devices: [device({ state: 'disconnected', disconnectedAt: '2026-12-25T00:06:00.000Z' })] }), issued, null)).toBe('gone');
    expect(enrollmentProgress(agent({ devices: [device({ state: 'expired', tokenExpiresAt: null })] }), issued, null)).toBe('gone');
    expect(enrollmentProgress(agent({}), issued, null)).toBe('gone');
    expect(enrollmentProgress(undefined, issued, null)).toBe('gone');
  });

  it('다시 붙이기는 그 서버를 번호로 찾고, 마지막으로 쓴 때가 코드를 만든 뒤인지 본다', () => {
    const old = device({ createdAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-24T23:30:00.000Z' });
    expect(enrollmentProgress(agent({ devices: [old] }), issued, 'd1')).toBe('gone');
    expect(enrollmentProgress(agent({ devices: [{ ...old, lastSeenAt: '2026-12-25T00:03:00.000Z' }] }), issued, 'd1')).toBe('attached');
    // 이름이 같아도 다른 서버이면 아니다.
    expect(enrollmentProgress(agent({ devices: [{ ...old, id: 'd2', lastSeenAt: '2026-12-25T00:03:00.000Z' }] }), issued, 'd1')).toBe('gone');
  });
});
