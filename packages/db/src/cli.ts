#!/usr/bin/env node
// 설치 운영자용 명령. PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD 환경 변수로 마이그레이션 계정을 지정한다.
//
//   node dist/cli.js migrate                      마이그레이션 적용(명령을 생략해도 같다)
//   node dist/cli.js accounts                     로그인한 적 있는 계정과 권한
//   node dist/cli.js grant <계정 코드> [항목...]    권한 변경
//       항목: create-projects, no-create-projects, install-admin, no-install-admin, disable, enable
//   node dist/cli.js agent set-manager <AI 계정 코드> <책임지는 사람의 계정 코드>
//       AI 팀원 계정을 책임지는 사람을 정한다. 정하기 전에는 그 계정의 요청이 모두 거절된다.
import { listAccounts, setAccountRights, setAgentManager } from './accounts.js';
import { GRANT_ITEMS, parseGrantItems } from './grant.js';
import { migrate } from './migrate.js';

const [command = 'migrate', ...args] = process.argv.slice(2);

if (command === 'migrate') {
  const { applied } = await migrate();
  console.log(applied.length === 0 ? '적용할 마이그레이션이 없습니다.' : `적용: ${applied.join(', ')}`);
} else if (command === 'accounts') {
  const yes = (value: boolean) => (value ? '예' : '아니오');
  for (const account of await listAccounts()) {
    console.log(
      account.kind === 'agent'
        ? `${account.id}  ${account.displayName}  AI 팀원  책임지는 사람: ${account.managedBy ?? '없음(요청이 거절됨)'}${account.disabled ? '  (정지)' : ''}`
        : `${account.id}  ${account.displayName}  프로젝트 생성: ${yes(account.canCreateProjects)}  설치 관리: ${yes(account.isInstallAdmin)}${account.disabled ? '  (정지)' : ''}`,
    );
  }
} else if (command === 'grant') {
  const [accountId, ...items] = args;
  let rights;
  try {
    if (accountId === undefined) throw new Error('Account code is missing');
    rights = parseGrantItems(items);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n사용법: grant <계정 코드> [${GRANT_ITEMS.join(' | ')}]...`);
    process.exit(2);
  }
  await setAccountRights({}, accountId, rights);
  console.log('변경했습니다.');
} else if (command === 'agent') {
  const [action, agentId, managerId] = args;
  if (action !== 'set-manager' || agentId === undefined || managerId === undefined) {
    console.error('사용법: agent set-manager <AI 계정 코드> <책임지는 사람의 계정 코드>');
    process.exit(2);
  }
  await setAgentManager({}, agentId, managerId);
  console.log('책임지는 사람을 정했습니다.');
} else {
  console.error('명령: migrate | accounts | grant | agent');
  process.exit(2);
}
