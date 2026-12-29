#!/usr/bin/env node
// Node 버전을 다른 모듈보다 먼저 확인한다. 모자라면 안내하고 끝낸다.
import './node-version.js';

/* `mandu` 명령.
     mandu enroll   이 서버를 AI 팀원 계정에 붙인다(일회용 등록 코드). 토큰 파일을 만든다
     mandu status   붙은 계정, 서버 이름, 토큰의 만료, AI 도구마다 MCP 등록과 훅의 설치 여부를 보여 준다
     mandu mcp      AI 도구가 띄우는 MCP 업무 도구(표준 입출력). install과 remove를 주면 AI 도구에 등록하고 뺀다
     mandu hooks    AI 도구의 설정에 작업 과정 기록(훅)을 더하고 뺀다
     mandu hook     그 훅이 부르는 명령. 사람이 직접 부르지 않는다
     mandu worker   개발 설정에서 모의 실행 배정을 기다린다
   어느 명령도 등록 코드와 토큰을 인수나 환경 변수로 받지 않고, 표준 출력과 표준 오류에 싣지 않는다.
   명령마다 필요한 모듈만 그때 불러온다. 훅은 도구를 쓸 때마다 돌므로 MCP 모듈까지 불러오면 느려진다. */

const [command, ...rest] = process.argv.slice(2);

async function main(): Promise<void> {
  // 훅은 무엇이 잘못돼도 조용히 0으로 끝난다. 아래의 오류 안내를 지나지 않는다.
  if (command === 'hook') {
    try {
      await (await import('./hook.js')).runHook(rest, process.env);
    } catch {
      process.exit(0);
    }
    return;
  }

  const { ConfigError, redact } = await import('./config.js');
  const fail = (message: string, code = 1) => {
    process.stderr.write(`mandu: ${redact(message)}\n`);
    process.exitCode = code;
  };
  // 인수가 틀린 경우에만 사용법을 함께 보인다. 받은 인수는 다시 적지 않는다.
  const failConfig = (message: string, usage: string, usageError: boolean) => (usageError ? fail(`${message}\n${usage}`, 2) : fail(message));

  if (command === 'worker') {
    if (process.env.MANDU_DEV_MOCK_RUNS !== '1' || process.platform !== 'linux') return fail('모의 실행은 Linux 개발 설정에서만 사용할 수 있습니다.', 2);
    if (rest.length === 0) {
      await (await import('./worker.js')).runWorker().catch(() => fail('배정 연결을 확인하세요.'));
      return;
    }
    // 아래 세 동작은 로컬 감시와 고정된 모의 프로세스 전용이다.
    if (rest.length !== 1) return fail('사용법: mandu worker', 2);
    if (rest[0] === 'guard') return (await import('./mock-runner.js')).guardRun();
    if (rest[0] === 'mock') return (await import('./mock-runner.js')).mockRun();
    if (rest[0] === 'leaf') {
      setTimeout(() => process.exit(0), 15_000);
      return;
    }
    return fail('사용법: mandu worker', 2);
  }
  if (command === 'mcp' && rest.length === 0) {
    const { log, runMcp } = await import('./mcp.js');
    // 예상하지 못한 오류로 멈출 때도 내용을 표준 출력에 쓰지 않고, 표준 오류에는 종류만 남긴다.
    process.on('uncaughtException', (error) => {
      log(`예상하지 못한 오류로 멈춥니다(${error.name})`);
      process.exit(1);
    });
    await runMcp(process.env).catch((error: unknown) => {
      log(error instanceof ConfigError ? error.message : `시작하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'})`);
      process.exitCode = 1;
    });
  } else if (command === 'mcp') {
    const { MCP_USAGE, runMcpSetup } = await import('./mcp-install.js');
    await runMcpSetup(rest, process.env).catch((error: unknown) => {
      if (error instanceof ConfigError) return failConfig(error.message, MCP_USAGE, /인수/.test(error.message));
      const code = (error as { code?: unknown } | null)?.code;
      return fail(`등록을 바꾸지 못했습니다(${typeof code === 'string' && /^E[A-Z]+$/.test(code) ? code : error instanceof Error ? error.name : '알 수 없는 오류'}).`);
    });
  } else if (command === 'enroll') {
    const { ENROLL_USAGE, explainEnrollFailure, runEnroll } = await import('./enroll.js');
    const { InputAborted } = await import('./secret-input.js');
    await runEnroll(rest).catch((error: unknown) => {
      if (error instanceof InputAborted) return fail('그만두었습니다. 아무것도 바꾸지 않았습니다.', 130);
      if (error instanceof ConfigError) return failConfig(error.message, ENROLL_USAGE, /인수|--url|--token-file/.test(error.message));
      return fail(explainEnrollFailure(error));
    });
  } else if (command === 'status') {
    const { runStatus, STATUS_USAGE } = await import('./status.js');
    const { ManduApiError } = await import('./client.js');
    const { explain } = await import('./errors.js');
    await runStatus(rest, process.env).catch((error: unknown) => {
      if (error instanceof ConfigError) return failConfig(error.message, STATUS_USAGE, /인수/.test(error.message));
      if (error instanceof ManduApiError) return fail(explain(error, 'read').message.replace(' 다시 시도하지 말고 사용자에게 알리세요.', ''));
      return fail(`확인하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'}). Mandu 서버가 이 명령보다 오래됐을 수 있습니다.`);
    });
  } else if (command === 'hooks') {
    const { HOOKS_USAGE, runHooks } = await import('./hooks.js');
    await runHooks(rest, process.env).catch((error: unknown) => {
      if (error instanceof ConfigError) return failConfig(error.message, HOOKS_USAGE, /인수/.test(error.message));
      const code = (error as { code?: unknown } | null)?.code;
      return fail(`설정 파일을 바꾸지 못했습니다(${typeof code === 'string' && /^E[A-Z]+$/.test(code) ? code : error instanceof Error ? error.name : '알 수 없는 오류'}).`);
    });
  } else {
    const [{ ENROLL_USAGE }, { STATUS_USAGE }, { HOOKS_USAGE }, { MCP_USAGE }] = await Promise.all([import('./enroll.js'), import('./status.js'), import('./hooks.js'), import('./mcp-install.js')]);
    const usage = [
      '사용법: mandu <enroll | status | mcp | hooks | worker>',
      ...[ENROLL_USAGE, STATUS_USAGE, MCP_USAGE, HOOKS_USAGE].map((item) => item.replace('사용법: ', '  ')),
      '  mandu mcp',
      '    환경 변수 MANDU_URL(https 주소)과 MANDU_TOKEN_FILE(AI 팀원 토큰 파일의 절대 경로)이 필요합니다.',
    ].join('\n');
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
  }
}

void main();
