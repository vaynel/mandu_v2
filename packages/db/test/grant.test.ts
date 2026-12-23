import { describe, expect, it } from 'vitest';
import { parseGrantItems } from '../src/grant.js';

describe('parseGrantItems', () => {
  it('항목을 권한 변경으로 바꾼다', () => {
    expect(parseGrantItems(['create-projects'])).toEqual({ canCreateProjects: true });
    expect(parseGrantItems(['install-admin', 'no-create-projects'])).toEqual({ isInstallAdmin: true, canCreateProjects: false });
    expect(parseGrantItems(['disable'])).toEqual({ disabled: true });
  });

  it('모르는 항목이나 객체에 원래 있는 이름은 받지 않는다', () => {
    for (const item of ['constructor', '__proto__', 'toString', 'admin', '']) {
      expect(() => parseGrantItems([item]), item).toThrow(/Unknown/);
    }
    expect(() => parseGrantItems([])).toThrow(/at least one/);
  });

  it('서로 반대인 항목을 함께 주면 받지 않는다', () => {
    expect(() => parseGrantItems(['disable', 'enable'])).toThrow(/conflict/i);
    expect(() => parseGrantItems(['create-projects', 'no-create-projects'])).toThrow(/conflict/i);
  });
});
