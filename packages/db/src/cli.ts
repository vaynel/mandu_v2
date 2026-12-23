#!/usr/bin/env node
// 설치 운영자용 명령. PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD 환경 변수로 마이그레이션 계정을 지정한다.
//
//   node dist/cli.js migrate                      마이그레이션 적용(명령을 생략해도 같다)
//   node dist/cli.js accounts                     로그인한 적 있는 계정과 권한
//   node dist/cli.js grant <계정 코드> [항목...]    권한 변경
//       항목: create-projects, no-create-projects, install-admin, no-install-admin, disable, enable
import { type AccountRights, listAccounts, setAccountRights } from './accounts.js';
import { migrate } from './migrate.js';

const [command = 'migrate', ...args] = process.argv.slice(2);

if (command === 'migrate') {
  const { applied } = await migrate();
  console.log(applied.length === 0 ? '적용할 마이그레이션이 없습니다.' : `적용: ${applied.join(', ')}`);
} else if (command === 'accounts') {
  const yes = (value: boolean) => (value ? '예' : '아니오');
  for (const account of await listAccounts()) {
    console.log(
      `${account.id}  ${account.displayName}  프로젝트 생성: ${yes(account.canCreateProjects)}  설치 관리: ${yes(account.isInstallAdmin)}${account.disabled ? '  (정지)' : ''}`,
    );
  }
} else if (command === 'grant') {
  const [accountId, ...items] = args;
  const changes: Record<string, AccountRights> = {
    'create-projects': { canCreateProjects: true },
    'no-create-projects': { canCreateProjects: false },
    'install-admin': { isInstallAdmin: true },
    'no-install-admin': { isInstallAdmin: false },
    disable: { disabled: true },
    enable: { disabled: false },
  };
  if (accountId === undefined || items.length === 0 || items.some((item) => changes[item] === undefined)) {
    console.error(`사용법: grant <계정 코드> [${Object.keys(changes).join(' | ')}]...`);
    process.exit(2);
  }
  await setAccountRights({}, accountId, Object.assign({}, ...items.map((item) => changes[item])));
  console.log('변경했습니다.');
} else {
  console.error('명령: migrate | accounts | grant');
  process.exit(2);
}
