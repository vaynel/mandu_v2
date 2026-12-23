import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ContractError, parseMessage } from '../src/index.js';
import { buildCases } from './cases.js';

/* 같은 메시지 목록을 Python 검사(scripts/check_contracts.py)에도 보내 판정이 같은지 대조한다.
   uv가 없는 환경에서는 건너뛴다. CI는 MANDU_REQUIRE_PYTHON=1로 건너뛰기를 막는다. */

const script = fileURLToPath(new URL('../../../scripts/check_contracts.py', import.meta.url));
const hasUv = spawnSync('uv', ['--version']).status === 0;
const required = process.env.MANDU_REQUIRE_PYTHON === '1';

function accepts(message: unknown): boolean {
  try {
    parseMessage(message);
    return true;
  } catch (error) {
    if (error instanceof ContractError) return false;
    throw error;
  }
}

describe.skipIf(!hasUv && !required)('Python 검사와 판정 대조', () => {
  it('같은 메시지 목록에 같은 판정을 내린다', { timeout: 180_000 }, () => {
    const cases = buildCases();
    const python = spawnSync('uv', ['run', script, '--verdicts'], {
      input: JSON.stringify(cases.map((c) => c.message)),
      encoding: 'utf8',
    });
    expect(python.status, python.stderr || String(python.error)).toBe(0);
    const verdicts = JSON.parse(python.stdout) as boolean[];
    expect(verdicts).toHaveLength(cases.length);

    const different = cases
      .map((c, index) => ({ name: c.name, typescript: accepts(c.message), python: verdicts[index] }))
      .filter((row) => row.typescript !== row.python);
    expect(different).toEqual([]);
  });
});
