import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Io } from '../src/config-file.js';
import { addArgs, mcpState, missingFiles, type Ran, runMcpSetup } from '../src/mcp-install.js';
import { toolLines } from '../src/status.js';

/* `mandu mcp install`과 `remove`: 다른 서버의 등록과 비밀값을 지키고, 확인을 받고, 이미 있는 mandu를 조용히 덮지 않는지. 임시 HOME으로만 한다. */

const ORIGIN = 'https://mandu.example';
const OTHERS = { github: { command: 'npx', args: ['-y', 'server'], env: { GITHUB_TOKEN: 'ghp_SECRET' } }, remote: { serverUrl: 'https://mcp.example', headers: { Authorization: 'Bearer SECRET' } } };
const realHome = process.env.HOME;
let home: string;
let tokenFile: string;
let env: Record<string, string>;
let ran: Array<{ command: string; args: string[] }>;
let outcome: Ran['outcome'];
/** `codex mcp get mandu --json`의 답. */
let got: Ran;
const NONE: Ran = { outcome: 'failed', stdout: '', stderr: "Error: No MCP server named 'mandu' found." };
const answer = (transport: object, enabled = true): Ran => ({ outcome: 'ok', stdout: JSON.stringify({ name: 'mandu', enabled, transport: { type: 'stdio', ...transport } }), stderr: 'WARNING' });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mandu-mcp-'));
  process.env.HOME = home;
  tokenFile = join(home, 'codex.token');
  writeFileSync(tokenFile, `mandu_agt_${'S'.repeat(43)}\n`, { mode: 0o600 });
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(home, '.codex'));
  env = { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile };
  ran = [];
  outcome = 'ok';
  got = NONE;
});
afterEach(() => {
  process.env.HOME = realHome;
});

async function run(args: string[], answer: boolean | null = true): Promise<{ text: string; asked: number }> {
  const seen = { text: '', asked: 0 };
  const io: Io = {
    print: (line) => void (seen.text += `${line}\n`),
    confirm: async () => ((seen.asked += 1), answer),
    now: () => new Date('2026-12-27T01:02:03.456Z'),
  };
  await runMcpSetup(args, env, io, async (command, given) => (given[1] === 'get' ? got : (ran.push({ command, args: given }), { outcome, stdout: '', stderr: '' })));
  return seen;
}
const agyFile = () => join(home, '.gemini', 'config', 'mcp_config.json');
const agy = (action: string, ...more: string[]) => [action, '--tool', 'antigravity', ...more];

describe('Antigravity', () => {
  it('다른 MCP 서버를 그대로 두고 더하고, 비밀값을 화면에 싣지 않으며, 두 번 실행해도 같고, 빼면 되돌아온다', async () => {
    writeFileSync(agyFile(), JSON.stringify({ mcpServers: OTHERS }, null, 2), { mode: 0o600 });
    const before = readFileSync(agyFile(), 'utf8');
    const first = await run(agy('install'));
    expect(first.asked).toBe(1);
    expect(first.text).not.toMatch(/SECRET|mandu_agt_/);
    const saved = JSON.parse(readFileSync(agyFile(), 'utf8')) as { mcpServers: Record<string, any> };
    expect(saved.mcpServers).toEqual({ ...OTHERS, mandu: { command: process.execPath, args: [process.argv[1], 'mcp'], env: { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile } } });
    expect(statSync(agyFile()).mode & 0o777).toBe(0o600);
    expect((await run(agy('install'))).text).toContain('이미 등록돼 있습니다');
    // 사용자가 더한 칸은 다시 등록해도 남는다.
    saved.mcpServers.mandu.timeoutSeconds = 60;
    writeFileSync(agyFile(), JSON.stringify(saved, null, 2));
    env.MANDU_URL = 'https://new.example';
    await run(agy('install', '--yes'));
    expect((JSON.parse(readFileSync(agyFile(), 'utf8')) as typeof saved).mcpServers.mandu).toMatchObject({ timeoutSeconds: 60, env: { MANDU_URL: 'https://new.example' } });
    await run(agy('remove', '--yes'));
    expect(readFileSync(agyFile(), 'utf8')).toBe(before);
  });

  it('비어 있는 파일에는 쓰고, 주석이 있거나 같은 이름의 다른 서버가 있거나 확인을 받지 못하면 바꾸지 않는다', async () => {
    writeFileSync(agyFile(), '');
    await run(agy('install'));
    expect(Object.keys((JSON.parse(readFileSync(agyFile(), 'utf8')) as { mcpServers: object }).mcpServers)).toEqual(['mandu']);
    for (const text of ['// 내 메모\n{ "mcpServers": {} }', '{"mcpServers": {"mandu": {"command": "other"}}}', '{"mcpServers": []}']) {
      writeFileSync(agyFile(), text);
      await expect(run(agy('install', '--yes')), text).rejects.toThrow('바꾸지 않았습니다');
      expect(readFileSync(agyFile(), 'utf8')).toBe(text);
    }
    writeFileSync(agyFile(), '{}');
    await expect(run(agy('install'), null)).rejects.toThrow('--yes');
    expect((await run(agy('install'), false)).text).toContain('그만두었습니다');
    expect(readFileSync(agyFile(), 'utf8')).toBe('{}');
    expect(ran).toEqual([]);
  });
});

describe('Codex와 Claude Code', () => {
  it('정식 명령을 셸 없이 실행한다. 확인 전에는 실행하지 않고, 이름이 비슷한 등록을 알린다', async () => {
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.mandu_v2]\ncommand = "node"\nargs = ["SECRET"]\n', { mode: 0o600 });
    await run(['install', '--tool', 'codex'], false);
    expect(ran).toEqual([]);
    const done = await run(['install', '--tool', 'codex']);
    expect(done.text).toContain('"mandu_v2"');
    expect(done.text).not.toMatch(/SECRET|mandu_agt_/);
    expect(ran).toEqual([{ command: 'codex', args: ['mcp', 'add', 'mandu', '--env', `MANDU_URL=${ORIGIN}`, '--env', `MANDU_TOKEN_FILE=${tokenFile}`, '--', process.execPath, process.argv[1], 'mcp'] }]);
    const backup = readdirSync(join(home, '.codex')).find((name) => name.includes('mandu-backup'))!;
    expect(statSync(join(home, '.codex', backup)).mode & 0o777).toBe(0o600);
    expect(addArgs('claude', { origin: ORIGIN, tokenFile: '/t' }, '/n', '/s')).toEqual(['mcp', 'add', '--scope', 'user', 'mandu', '-e', `MANDU_URL=${ORIGIN}`, '-e', 'MANDU_TOKEN_FILE=/t', '--', '/n', '/s', 'mcp']);
  });

  it('명령이 없거나 실패하면 직접 실행할 한 줄을 알린다', async () => {
    outcome = 'missing';
    await expect(run(['install', '--tool', 'codex', '--yes'])).rejects.toThrow(/찾지 못했습니다.*codex mcp add mandu/);
    outcome = 'failed';
    await expect(run(['install', '--yes'])).rejects.toThrow(/실패했습니다.*claude mcp add/);
  });

  /* 앞의 세 가지는 표를 직접 읽던 코드가 등록이 없다고 보고 덮어쓰던 모양이다. 답은 codex 0.172.0이 그 파일에서 준 것과 같다. */
  it.each([
    ['인라인 표', '[mcp_servers]\nmandu = { command = "other", env = { KEY = "SECRET" } }\n'],
    ['점 표기', 'mcp_servers.mandu.command = "other"\nmcp_servers.mandu.env.KEY = "SECRET"\n'],
    ['주석에 든 Mandu의 값', '[mcp_servers.mandu]\ncommand = "other"\n[mcp_servers.mandu.env]\nKEY = "SECRET"\n# MANDU_URL = "https://mandu.example"\n# MANDU_TOKEN_FILE = "/t"\n'],
  ])('%s로 적은 같은 이름의 다른 등록을 덮어쓰거나 빼지 않고, 그 값을 보이지 않는다', async (_name, toml) => {
    writeFileSync(join(home, '.codex', 'config.toml'), toml);
    got = answer({ command: 'other', args: [], env: { KEY: 'SECRET' } });
    for (const args of [['install', '--yes'], ['install'], ['remove', '--yes']]) {
      const error = await run([...args, '--tool', 'codex']).catch((failure: unknown) => failure);
      expect(String(error), args.join(' ')).toMatch(/다른 MCP 서버|사용자 범위로 등록한 mandu가 없습니다/);
      expect(String(error)).toContain('바꾸지 않았습니다');
      expect(String(error)).not.toContain('SECRET');
    }
    expect(ran).toEqual([]);
    expect(readdirSync(join(home, '.codex'))).toEqual(['config.toml']);
  });

  it('codex의 답을 읽을 수 없으면 등록이 없다고 보지 않고 멈춘다. 오류에 그 답을 싣지 않는다', async () => {
    writeFileSync(join(home, '.codex', 'config.toml'), 'x');
    for (const reply of [{ outcome: 'ok', stdout: 'SECRET', stderr: '' }, { outcome: 'failed', stdout: '', stderr: 'TOML parse error SECRET' }, { outcome: 'missing', stdout: '', stderr: '' }, { outcome: 'ok', stdout: '{"name":"other","transport":{}}', stderr: '' }] as const) {
      got = reply;
      const error = await run(['install', '--tool', 'codex', '--yes']).catch((failure: unknown) => failure);
      expect(String(error)).toContain('확인하지 못했습니다');
      expect(String(error)).not.toContain('SECRET');
    }
    expect(ran).toEqual([]);
  });

  it('명령까지 같고 켜져 있을 때만 이미 등록된 것으로 보고, 아니면 다시 등록한다', async () => {
    const mine = { command: process.execPath, args: [process.argv[1], 'mcp'], env: { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile } };
    got = answer(mine);
    expect((await run(['install', '--tool', 'codex'])).text).toContain('이미 등록돼 있습니다');
    expect(ran).toEqual([]);
    for (const other of [answer({ ...mine, args: ['/gone/mandu.mjs', 'mcp'] }), answer({ ...mine, command: '/gone/node' }), answer(mine, false)]) {
      ran = [];
      got = other;
      await run(['install', '--tool', 'codex']);
      expect(ran).toHaveLength(1);
    }
    got = answer({ ...mine, args: ['/gone/mandu.mjs', 'mcp'] });
    const { registration } = await mcpState('codex', env, home, async () => got);
    expect(await missingFiles(registration!)).toEqual(['/gone/mandu.mjs']);
    await run(['remove', '--tool', 'codex', '--yes']);
    expect(ran.at(-1)!.args).toEqual(['mcp', 'remove', 'mandu']);
    // Antigravity에서 꺼 둔 것은 켠다.
    got = NONE;
    writeFileSync(agyFile(), JSON.stringify({ mcpServers: { mandu: { ...mine, disabled: true, timeoutSeconds: 9 } } }));
    await run(agy('install'));
    expect((JSON.parse(readFileSync(agyFile(), 'utf8')) as { mcpServers: object }).mcpServers).toEqual({ mandu: { ...mine, timeoutSeconds: 9 } });
  });

  it('복사본은 원본의 권한과 상관없이 본인만 읽고, 복사하지 못하면 명령을 실행하지 않는다', async () => {
    const file = join(home, '.codex', 'config.toml');
    writeFileSync(file, 'token = "SECRET"\n', { mode: 0o644 });
    await run(['install', '--tool', 'codex']);
    const backup = readdirSync(join(home, '.codex')).find((name) => name.includes('mandu-backup'))!;
    expect(statSync(join(home, '.codex', backup)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home, '.codex', backup), 'utf8')).toBe('token = "SECRET"\n');
    ran = [];
    chmodSync(join(home, '.codex'), 0o500);
    if (process.getuid?.() !== 0) await expect(run(['install', '--tool', 'codex'])).rejects.toThrow('복사해 두지 못했습니다');
    chmodSync(join(home, '.codex'), 0o700);
    expect(ran).toEqual([]);
  });

  it('환경 변수가 다른 도구의 토큰 파일을 가리키면 멈추고, 직접 고른 것이면 알린다', async () => {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { mandu: { command: 'n', args: [], env: { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile } } } }));
    await expect(run(['install', '--tool', 'codex', '--yes'])).rejects.toThrow('Claude Code의 토큰 파일을 가리킵니다');
    await expect(run(agy('install', '--yes'))).rejects.toThrow('MANDU_TOKEN_FILE');
    expect(ran).toEqual([]);
    expect((await run(['install', '--tool', 'codex', '--token-file', tokenFile])).text).toContain('주의: 이 토큰 파일은 Claude Code도 씁니다');
  });

  it('같으면 바꾸지 않고, 다른 mandu가 있으면 멈춘다', async () => {
    const entry = { command: process.execPath, args: [process.argv[1], 'mcp'], env: { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile } };
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { mandu: entry } }));
    expect((await run(['install'])).text).toContain('이미 등록돼 있습니다');
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { mandu: { command: 'other' } } }));
    await expect(run(['install', '--yes'])).rejects.toThrow('다른 MCP 서버');
    await expect(run(['remove', '--yes'])).rejects.toThrow('다른 MCP 서버');
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { '/repo': { mcpServers: { mandu: entry } } } }));
    expect((await mcpState('claude', env)).registration).toMatchObject({ local: true });
    expect((await run(['remove'])).text).toContain('바꾼 것이 없습니다');
    expect(ran).toEqual([]);
  });

  it('인수가 틀리면 아무것도 하지 않는다', async () => {
    for (const args of [['nope'], ['install', '--tool', 'x'], ['remove', '--url', ORIGIN], ['remove', '--print'], ['install', '--token', 'x']]) await expect(run(args), args.join(' ')).rejects.toThrow('인수');
    expect(ran).toEqual([]);
  });
});

describe('mandu status의 도구별 줄', () => {
  it('등록과 설치 여부를 도구마다 보이고, 쓰지 않는 도구는 붙이는 방법만 보인다', async () => {
    const config = { origin: ORIGIN, tokenFile };
    const reply = answer({ command: '/gone/node', args: ['/gone/mandu.mjs', 'mcp'], env: { MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile } }, false);
    writeFileSync(join(home, 'codex'), `#!/bin/sh\necho '${reply.stdout}'\n`, { mode: 0o755 });
    env.PATH = `${home}:${process.env.PATH}`;
    const codex = (await toolLines('codex', config, env, '/s')).join('\n');
    expect(codex).toContain('Codex 업무 도구(MCP): 등록됨');
    expect(codex).toContain('등록이 꺼져 있어');
    expect(codex).toContain('파일이 없어 시작하지 못합니다(/gone/node, /gone/mandu.mjs)');
    expect(codex).toMatch(/Codex 작업 과정 기록\(훅\): 설치되지 않음\. 설치: .* hooks install --tool codex /);
    writeFileSync(agyFile(), '// 주석\n{"mcpServers": {"x": {"env": {"T": "SECRET"}}}}');
    const lines = (await toolLines('antigravity', config, env, '/s')).join('\n');
    expect(lines).toContain('Antigravity 업무 도구(MCP): 확인하지 못했습니다');
    expect(lines).not.toContain('SECRET');
    expect(await toolLines('claude', { origin: ORIGIN, tokenFile: join(home, 'none') }, env, '/s')).toEqual([expect.stringMatching(/^Claude Code: 쓰지 않음.* enroll --url /)]);
  });
});
