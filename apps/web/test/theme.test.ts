import { describe, expect, it } from 'vitest';
import { parseTheme } from '../src/lib/theme.js';

describe('parseTheme', () => {
  it('저장된 밝게와 어둡게는 그대로 쓴다', () => {
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
  });

  it('고른 적이 없거나 모르는 값이면 기기 설정을 따른다', () => {
    expect(parseTheme(null)).toBe('system');
    expect(parseTheme('')).toBe('system');
    expect(parseTheme('sepia')).toBe('system');
  });
});
