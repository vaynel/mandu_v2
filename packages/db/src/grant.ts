import type { AccountRights } from './accounts.js';

const ITEMS = new Map<string, AccountRights>([
  ['create-projects', { canCreateProjects: true }],
  ['no-create-projects', { canCreateProjects: false }],
  ['install-admin', { isInstallAdmin: true }],
  ['no-install-admin', { isInstallAdmin: false }],
  ['disable', { disabled: true }],
  ['enable', { disabled: false }],
]);

export const GRANT_ITEMS = [...ITEMS.keys()];

/** 운영자 명령의 항목을 권한 변경으로 바꾼다. 모르는 항목이나 서로 반대인 항목이 있으면 아무것도 하지 않게 오류를 낸다. */
export function parseGrantItems(items: readonly string[]): AccountRights {
  if (items.length === 0) throw new Error('Give at least one item');
  const rights: AccountRights = {};
  for (const item of items) {
    const change = ITEMS.get(item);
    if (change === undefined) throw new Error(`Unknown item: ${item}`);
    for (const [key, value] of Object.entries(change) as Array<[keyof AccountRights, boolean]>) {
      if (rights[key] !== undefined && rights[key] !== value) throw new Error(`Items conflict: ${item}`);
      rights[key] = value;
    }
  }
  return rights;
}
