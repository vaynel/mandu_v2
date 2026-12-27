#!/usr/bin/env node
// 설치 운영자용 명령. PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD 환경 변수로 마이그레이션 계정을 지정한다.
//
//   node dist/cli.js migrate                      마이그레이션 적용(명령을 생략해도 같다)
//   node dist/cli.js accounts                     로그인한 적 있는 계정과 권한
//   node dist/cli.js grant <계정 코드> [항목...]    권한 변경
//       항목: create-projects, no-create-projects, install-admin, no-install-admin, disable, enable
//   node dist/cli.js agent create <이름> <표시 이름> <책임지는 사람의 계정 코드>
//       AI 팀원 계정을 만든다. 세션과 토큰은 만들지 않는다. 같은 이름이 있으면 멈춘다.
//   node dist/cli.js agent set-manager <AI 계정 코드> <책임지는 사람의 계정 코드>
//       AI 팀원 계정을 책임지는 사람을 정한다. 정하기 전에는 그 계정의 요청이 모두 거절된다.
//   node dist/cli.js agent token issue <AI 계정 코드나 이름> [--out <파일의 절대 경로>] [--note <메모>] [--device <서버 이름>] [--replace]
//       AI 팀원 토큰을 발급한다(30일, 14일 동안 쓰지 않으면 끝남). --out을 주면 본인만 읽는 파일(0600)에만 쓰고 화면에 내보내지 않는다.
//       주지 않으면 토큰을 한 번만 출력한다. 토큰은 서버에 묶인다(--device, 기본 dev-host). 서버마다 살아 있는 토큰은 둘까지다.
//   node dist/cli.js agent token list [<AI 계정 코드나 이름>]      발급한 토큰의 번호와 상태(값은 나오지 않는다)
//   node dist/cli.js agent token revoke <AI 계정 코드나 이름> [<토큰 번호>]   토큰 하나, 또는 그 계정의 토큰 전부를 회수
//   node dist/cli.js agent device list [<AI 계정 코드나 이름>]      AI 팀원이 붙은 서버의 번호, 이름과 상태
//   node dist/cli.js agent device disconnect <AI 계정 코드나 이름> <서버 번호나 이름>   서버 하나를 끊는다(그 서버의 토큰만 끝난다)
//   node dist/cli.js agent enroll-code <AI 계정 코드나 이름> (--name <새 서버의 이름> | --device <다시 붙일 서버>) [--out <파일의 절대 경로>]
//       새 서버를 붙이는 일회용 등록 코드를 만든다(10분, 한 번). 화면이 생기기 전의 수단이다. 붙일 서버에서 `mandu enroll`에 붙여 넣는다.
import { createAgentAccount, listAccounts, setAccountRights, setAgentManager } from './accounts.js';
import { GRANT_ITEMS, parseGrantItems } from './grant.js';
import { migrate } from './migrate.js';
import { DEVICE_USAGE, runDeviceCommand, runEnrollCodeCommand } from './device-command.js';
import { runTokenCommand, TOKEN_USAGE, UsageError } from './token-command.js';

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
} else if (command === 'agent' && args[0] === 'token') {
  try {
    await runTokenCommand({}, args.slice(1), (line) => console.log(line));
  } catch (error) {
    // 오류 글에는 토큰이 없다. 사용법이 틀린 경우에만 사용법을 함께 보인다.
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof UsageError) console.error(TOKEN_USAGE);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
} else if (command === 'agent' && (args[0] === 'device' || args[0] === 'enroll-code')) {
  try {
    if (args[0] === 'device') await runDeviceCommand({}, args.slice(1), (line) => console.log(line));
    else await runEnrollCodeCommand({}, args.slice(1), (line) => console.log(line));
  } catch (error) {
    // 오류 글에는 코드가 없다. 사용법이 틀린 경우에만 사용법을 함께 보인다.
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof UsageError) console.error(DEVICE_USAGE);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
} else if (command === 'agent' && args[0] === 'create') {
  const [, name, displayName, managerId] = args;
  if (name === undefined || displayName === undefined || managerId === undefined || args.length > 4) {
    console.error('사용법: agent create <이름> <표시 이름> <책임지는 사람의 계정 코드>');
    process.exit(2);
  }
  try {
    console.log(`AI 팀원 계정을 만들었습니다. 계정 코드: ${await createAgentAccount({}, name, displayName, managerId)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
} else if (command === 'agent') {
  const [action, agentId, managerId] = args;
  if (action !== 'set-manager' || agentId === undefined || managerId === undefined) {
    console.error(`사용법: agent create <이름> <표시 이름> <책임지는 사람의 계정 코드>\n        agent set-manager <AI 계정 코드> <책임지는 사람의 계정 코드>\n${TOKEN_USAGE}\n${DEVICE_USAGE}`);
    process.exit(2);
  }
  await setAgentManager({}, agentId, managerId);
  console.log('책임지는 사람을 정했습니다.');
} else {
  console.error('명령: migrate | accounts | grant | agent');
  process.exit(2);
}
