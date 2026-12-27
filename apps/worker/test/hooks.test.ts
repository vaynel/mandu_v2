import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Io } from '../src/config-file.js';
import { hookEntries, hooksInstallCommand, hooksState, missingPrograms, runHooks, settingsPath, withHooks, withoutHooks } from '../src/hooks.js';

/* `mandu hooks install`과 `remove`: 있던 설정을 지키고, 겹치지 않고, 되돌릴 수 있고, 깨진 파일은 건드리지 않는지. 임시 HOME으로만 한다. */

const TOKEN = `mandu_agt_${'S'.repeat(43)}`;
const ORIGIN = 'https://mandu.example';
let home: string;
let file: string;
let tokenFile: string;
let env: Record<string, string>;

const EXISTING = {
  model: 'opus',
  hooks: {
    PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'prettier --write' }] }],
    Stop: [{ hooks: [{ type: 'command', command: '/home/me/bin/notify stop hook' }] }],
    PreToolUse: [],
  },
  permissions: { allow: ['Bash(ls:*)'] },
};
const write = (value: unknown, indent: number | string = 2) => writeFileSync(file, `${JSON.stringify(value, null, indent)}\n`);
const read = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, any>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mandu-hooks-'));
  mkdirSync(join(home, '.claude'));
  file = join(home, '.claude', 'settings.json');
  tokenFile = join(home, 'my agent.token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  env = { CLAUDE_CONFIG_DIR: join(home, '.claude'), MANDU_URL: ORIGIN, MANDU_TOKEN_FILE: tokenFile };
});

interface Ran {
  lines: string[];
  asked: number;
}
async function run(args: string[], answer: boolean | null | (() => boolean) = null): Promise<Ran> {
  const ran: Ran = { lines: [], asked: 0 };
  const io: Io = {
    print: (line) => void ran.lines.push(line),
    confirm: async () => {
      ran.asked += 1;
      return typeof answer === 'function' ? answer() : answer;
    },
    now: () => new Date('2026-12-27T01:02:03.456Z'),
  };
  await runHooks(args, env, io);
  return ran;
}
const install = (answer: boolean | null | (() => boolean) = true) => run(['install'], answer);

describe('설치', () => {
  it('바뀔 내용을 먼저 보이고 확인을 받은 뒤, 있던 설정과 다른 훅을 그대로 두고 더한다', async () => {
    write(EXISTING);
    const before = readFileSync(file, 'utf8');
    const ran = await install();
    expect(ran.asked).toBe(1);
    expect(ran.lines.join('\n')).toContain('"SessionStart"');
    const after = read();
    expect(after).toMatchObject({ model: 'opus', permissions: EXISTING.permissions });
    expect(Object.keys(after)).toEqual(Object.keys(EXISTING));
    expect(after.hooks.PostToolUse[0]).toEqual(EXISTING.hooks.PostToolUse[0]);
    expect(after.hooks.Stop[0]).toEqual(EXISTING.hooks.Stop[0]);
    expect(after.hooks.PreToolUse).toEqual([]);
    // 더한 것: 이벤트마다 하나. 도구를 쓴 뒤의 훅은 뒤에서 돌고, 종료 훅에는 시간을 적지 않는다.
    const command = (event: string) => `${process.execPath} ${process.argv[1]} hook ${event} --url ${ORIGIN} --token-file '${tokenFile}'`;
    expect(after.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: command('session-start'), timeout: 5 }] }]);
    expect(after.hooks.PostToolUse[1]).toEqual({ hooks: [{ type: 'command', command: command('post-tool-use'), timeout: 10, async: true }] });
    expect(after.hooks.Stop[1]).toEqual({ hooks: [{ type: 'command', command: command('stop'), timeout: 6 }] });
    expect(after.hooks.Notification).toEqual([{ matcher: 'permission_prompt|elicitation_dialog|elicitation_url_dialog', hooks: [{ type: 'command', command: command('notification'), timeout: 10, async: true }] }]);
    expect(after.hooks.SessionEnd).toEqual([{ hooks: [{ type: 'command', command: command('session-end') }] }]);
    // 원본은 옆에 남고, 토큰의 값은 설정에도 출력에도 없다.
    const backup = readdirSync(join(home, '.claude')).find((name) => name.includes('mandu-backup'))!;
    expect(readFileSync(join(home, '.claude', backup), 'utf8')).toBe(before);
    expect(`${readFileSync(file, 'utf8')}${ran.lines.join('')}`).not.toContain('mandu_agt_');
    expect(readdirSync(join(home, '.claude')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('두 번 실행해도 겹치지 않고, 같으면 파일을 다시 쓰지 않는다. 뒤에 다른 훅이 더해졌어도 같다', async () => {
    write(EXISTING);
    await install();
    const once = read();
    once.hooks.Stop.push({ hooks: [{ type: 'command', command: 'later' }] });
    write(once);
    const count = readdirSync(join(home, '.claude')).length;
    expect((await install()).lines.join()).toContain('이미 설치돼 있습니다');
    expect(read()).toEqual(once);
    expect(readdirSync(join(home, '.claude'))).toHaveLength(count);
  });

  it('주소나 토큰 파일이 바뀌면 앞의 것을 바꾸고 하나만 남긴다', async () => {
    write(EXISTING);
    await install();
    env.MANDU_URL = 'https://new.example';
    const ran = await install();
    expect(ran.lines.join('\n')).toContain('앞서 더한 Mandu 훅 5개를');
    expect(readFileSync(file, 'utf8').match(/ hook stop /g)).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).not.toContain(ORIGIN);
  });

  it('거절하면, 물을 수 없으면, --print면 바꾸지 않는다. --yes면 묻지 않는다', async () => {
    write(EXISTING);
    const before = readFileSync(file, 'utf8');
    await install(false);
    await expect(install(null)).rejects.toThrow('--yes');
    const printed = await run(['install', '--print']);
    expect(JSON.parse(printed.lines.join('\n'))).toHaveProperty('hooks.SessionEnd');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readdirSync(join(home, '.claude'))).toEqual(['settings.json']);
    expect((await run(['install', '--yes'])).asked).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toBe(before);
  });

  it('확인하는 사이에 파일이 바뀌었으면 덮어쓰지 않는다', async () => {
    write(EXISTING);
    await expect(install(() => (write({ changed: true }), true))).rejects.toThrow('설정 파일이 바뀌었습니다');
    expect(read()).toEqual({ changed: true });
    expect(readdirSync(join(home, '.claude'))).toEqual(['settings.json']);
  });

  it.each([
    ['깨진 JSON', '{"hooks": {'],
    ['주석이 든 JSON', '{ // note\n "model": "opus" }'],
    ['객체가 아님', '[]'],
    ['hooks가 배열', '{"hooks": []}'],
    ['이벤트가 객체', '{"hooks": {"Stop": {}}}'],
  ])('%s이면 고치지 않고 멈춘다', async (_name, text) => {
    writeFileSync(file, text);
    await expect(run(['install', '--yes'])).rejects.toThrow('바꾸지 않았습니다');
    await expect(run(['remove', '--yes'])).rejects.toThrow('바꾸지 않았습니다');
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(readdirSync(join(home, '.claude'))).toEqual(['settings.json']);
  });

  it('심볼릭 링크는 링크로 두고 가리키는 파일을 고치며, 권한과 들여쓰기를 지킨다', async () => {
    const real = join(home, 'dotfiles.json');
    writeFileSync(real, JSON.stringify(EXISTING, null, '\t'));
    chmodSync(real, 0o640);
    symlinkSync(real, file);
    await install();
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(readlinkSync(file)).toBe(real);
    expect(statSync(real).mode & 0o777).toBe(0o640);
    expect(readFileSync(real, 'utf8')).toMatch(/^\{\n\t"model"/);
    expect(readFileSync(real, 'utf8').endsWith('}')).toBe(true);
    mkdirSync(join(home, 'other'));
    symlinkSync(join(home, 'none'), join(home, 'other', 'settings.json'));
    env.CLAUDE_CONFIG_DIR = join(home, 'other');
    await expect(install()).rejects.toThrow('링크');
    expect(existsSync(join(home, 'none'))).toBe(false);
  });

  it('설정 파일이 없으면 본인만 읽는 파일로 만들고, 토큰 파일이 없으면 설치하지 않는다', async () => {
    await install();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(Object.keys(read().hooks).sort()).toEqual(['Notification', 'PostToolUse', 'SessionEnd', 'SessionStart', 'Stop']);
    env.MANDU_TOKEN_FILE = join(home, 'missing');
    await expect(install()).rejects.toThrow('토큰 파일');
  });
});

describe('Codex와 Antigravity', () => {
  /** 도구마다 설정 파일의 자리와, 이미 있던 내용과, 깨진 모양. */
  const cases = {
    codex: { place: ['.codex', 'hooks.json'], existing: { description: '내 훅', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }], PreCompact: [] } }, broken: ['{"hooks": []}', '{"hooks": {"Stop": {}}}', '{'], events: ['Interrupt', 'PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop'] },
    antigravity: { place: ['.gemini', 'config', 'hooks.json'], existing: { lint: { enabled: false, PostToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }], Stop: [{ command: './done.sh' }] } }, broken: ['{"lint": []}', '{"lint": {"Stop": {}}}', '// 주석\n{}'], events: ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop'] },
  };

  describe.each(['codex', 'antigravity'] as const)('%s', (tool) => {
    const { place, broken, events } = cases[tool];
    const existing: Record<string, any> = cases[tool].existing;
    let folder: string;
    const args = (action: string, ...more: string[]) => [action, '--tool', tool, ...more];
    beforeEach(() => {
      folder = join(home, ...place.slice(0, -1));
      file = join(home, ...place);
      mkdirSync(folder, { recursive: true });
      process.env.HOME = home;
      env.CODEX_HOME = join(home, '.codex');
    });
    const realHome = process.env.HOME;
    afterEach(() => {
      process.env.HOME = realHome;
    });

    it('있던 훅을 그대로 두고 그 뒤에 더하며, 두 번 실행해도 겹치지 않고, 빼면 설치 전과 같다', async () => {
      write(existing);
      const before = readFileSync(file, 'utf8');
      const ran = await run(args('install'), true);
      expect(ran.asked).toBe(1);
      const after = read();
      const spec = tool === 'codex' ? after.hooks : after['mandu-activity'];
      expect(Object.keys(spec).filter((name) => name !== 'PreCompact').sort()).toEqual([...events]);
      if (tool === 'codex') {
        expect(after.description).toBe('내 훅');
        expect(after.hooks.Stop[0]).toEqual(existing.hooks.Stop[0]);
        expect(after.hooks.Stop).toHaveLength(2);
        expect(ran.lines.join('\n')).toContain('/hooks');
      } else {
        expect(after.lint).toEqual(existing.lint);
        // 시작과 멈춤은 묶음 없이, 도구의 앞뒤는 묶음 안에 적는다.
        expect(after['mandu-activity'].Stop[0].command).toContain(' hook stop --tool antigravity --url ');
        expect(after['mandu-activity'].PreToolUse[0].matcher).toBe('ask_question');
        expect(JSON.stringify(after)).not.toContain('async');
      }
      expect(readFileSync(file, 'utf8').match(new RegExp(` hook [a-z-]+ --tool ${tool} --url `, 'g'))).toHaveLength(events.length);
      expect(await hooksState({ origin: ORIGIN, tokenFile }, file, tool)).toBe('installed');
      expect(await hooksState({ origin: ORIGIN, tokenFile: '/other' }, file, tool)).toBe('partial');
      expect((await run(args('install'), true)).lines.join()).toContain('이미 설치돼 있습니다');
      expect(readFileSync(readdirSync(folder).filter((name) => name.includes('mandu-backup')).map((name) => join(folder, name))[0]!, 'utf8')).toBe(before);
      expect(`${readFileSync(file, 'utf8')}${ran.lines.join('')}`).not.toContain('mandu_agt_');
      await run(args('remove', '--yes'));
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('비어 있거나 없는 파일에는 새로 쓰고, 깨졌거나 모양이 다르면 고치지 않는다', async () => {
      writeFileSync(file, '');
      await run(args('install', '--yes'));
      expect(await hooksState({ origin: ORIGIN, tokenFile }, file, tool)).toBe('installed');
      for (const text of broken) {
        writeFileSync(file, text);
        const count = readdirSync(folder).length;
        await expect(run(args('install', '--yes')), text).rejects.toThrow('바꾸지 않았습니다');
        await expect(run(args('remove', '--yes')), text).rejects.toThrow('바꾸지 않았습니다');
        expect(readFileSync(file, 'utf8')).toBe(text);
        expect(readdirSync(folder)).toHaveLength(count);
      }
    });
  });

  it('다시 설치할 때 있던 자리에서 바꿔 다른 훅의 순서가 그대로다', () => {
    const at = (origin: string) => hookEntries({ origin, tokenFile: '/t' }, '/n', '/s', 'codex');
    const other = (command: string) => ({ hooks: [{ type: 'command', command }] });
    const before = withHooks({ hooks: { Stop: [other('first')] } }, at(ORIGIN), 'codex') as { hooks: Record<string, object[]> };
    before.hooks.Stop!.push(other('last'));
    before.hooks.SessionStart!.push(other('later'));
    const after = withHooks(before, at('https://new.example'), 'codex') as typeof before;
    expect(after.hooks.Stop).toEqual([other('first'), at('https://new.example').Stop![0], other('last')]);
    expect(after.hooks.SessionStart).toEqual([at('https://new.example').SessionStart![0], other('later')]);
    expect(JSON.stringify(after)).not.toContain(ORIGIN);
    // 겹쳐 있던 것은 하나만 남긴다.
    before.hooks.Stop!.push(at(ORIGIN).Stop![0] as object);
    expect((withHooks(before, at(ORIGIN), 'codex') as typeof before).hooks.Stop).toHaveLength(3);
  });

  it('Antigravity에서 꺼 둔 훅은 설치된 것으로 보지 않고, 다시 설치하면 켠다', async () => {
    const config = { origin: ORIGIN, tokenFile };
    const spec = withHooks({}, hookEntries(config, '/n', '/s', 'antigravity'), 'antigravity');
    const target = join(home, 'agy.json');
    writeFileSync(target, JSON.stringify({ 'mandu-activity': { enabled: false, ...(spec['mandu-activity'] as object) } }));
    expect(await hooksState(config, target, 'antigravity')).toBe('partial');
    expect(withHooks(JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>, hookEntries(config, '/n', '/s', 'antigravity'), 'antigravity')).toEqual(spec);
  });

  it('도구마다 자리가 다르고, 모르는 도구는 거절한다', async () => {
    expect(settingsPath({}, '/h', 'codex')).toBe('/h/.codex/hooks.json');
    expect(settingsPath({ CODEX_HOME: '/c' }, '/h', 'codex')).toBe('/c/hooks.json');
    expect(settingsPath({ CODEX_HOME: 'relative' }, '/h', 'codex')).toBe('/h/.codex/hooks.json');
    expect(settingsPath({}, '/h', 'antigravity')).toBe('/h/.gemini/config/hooks.json');
    await expect(run(['install', '--tool', 'cursor'], true)).rejects.toThrow('인수');
    expect(hooksInstallCommand({ origin: ORIGIN, tokenFile: '/t' }, '/n', '/s', 'codex')).toBe(`/n /s hooks install --tool codex --url ${ORIGIN} --token-file /t`);
  });
});

describe('빼기와 상태', () => {
  it('자기가 더한 것만 빼고 설치 전과 같게 되돌린다', async () => {
    write(EXISTING);
    const before = readFileSync(file, 'utf8');
    await install();
    await run(['remove', '--yes']);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect((await run(['remove'])).lines.join()).toContain('Mandu 훅이 없습니다');
  });

  it('같은 묶음에 다른 훅이 섞여 있으면 그 훅은 남긴다', () => {
    const entries = hookEntries({ origin: ORIGIN, tokenFile: '/t' }, '/n', '/s');
    const ours = (entries.Stop![0] as { hooks: object[] }).hooks[0]!;
    const mine = { type: 'command', command: 'mandu hook stop' };
    expect(withoutHooks({ hooks: { Stop: [{ hooks: [ours, mine] }] } })).toEqual({ hooks: { Stop: [{ hooks: [mine] }] } });
    expect(withoutHooks(withHooks({}, entries))).toEqual({});
  });

  it('설치 여부를 알린다', async () => {
    const config = { origin: ORIGIN, tokenFile };
    expect(await hooksState(config, file)).toBe('none');
    await install();
    expect(await hooksState(config, file)).toBe('installed');
    expect(await hooksState({ ...config, origin: 'https://other.example' }, file)).toBe('partial');
    const partial = read();
    delete partial.hooks.Stop;
    write(partial);
    expect(await hooksState(config, file)).toBe('partial');
    writeFileSync(file, '{');
    expect(await hooksState(config, file)).toBe('unreadable');
  });

  it('훅이 부르는 Node나 명령 파일이 없어졌으면 알린다', async () => {
    const node = join(home, 'it\'s node');
    const script = join(home, 'mandu.mjs');
    writeFileSync(node, '', { mode: 0o755 });
    writeFileSync(script, '');
    write(withHooks(EXISTING, hookEntries({ origin: ORIGIN, tokenFile }, node, script)));
    expect(await missingPrograms(file)).toEqual([]);
    rmSync(node);
    expect(await missingPrograms(file)).toEqual([node]);
    rmSync(script);
    expect(await missingPrograms(file)).toEqual([node, script]);
  });

  it('인수가 틀리면 아무것도 하지 않는다', async () => {
    for (const args of [[], ['nope'], ['install', '--token', 'x'], ['remove', '--url', ORIGIN], ['remove', '--print']]) await expect(run(args, true), args.join(' ')).rejects.toThrow('인수');
    expect(existsSync(file)).toBe(false);
  });

  it('안내하는 명령과 설정 파일의 자리', () => {
    expect(hooksInstallCommand({ origin: ORIGIN, tokenFile: '/a b/t' }, '/n', '/s')).toBe(`/n /s hooks install --url ${ORIGIN} --token-file '/a b/t'`);
    expect(settingsPath({}, '/h')).toBe('/h/.claude/settings.json');
  });
});
