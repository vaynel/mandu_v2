#!/usr/bin/env node
import { ConfigError } from './config.js';
import { log, runMcp } from './mcp.js';

/* `mandu` 명령. 지금은 하위 명령 `mcp`만 있다. `mandu worker`와 `mandu hook`은 워커를 만들 때 더한다. */

const [command, ...rest] = process.argv.slice(2);

if (command !== 'mcp' || rest.length > 0) {
  process.stderr.write('사용법: mandu mcp\n  환경 변수 MANDU_URL(https 주소)과 MANDU_TOKEN_FILE(AI 팀원 토큰 파일의 절대 경로)이 필요합니다.\n');
  process.exitCode = 2;
} else {
  // 예상하지 못한 오류로 멈출 때도 내용을 표준 출력에 쓰지 않고, 표준 오류에는 종류만 남긴다.
  process.on('uncaughtException', (error) => {
    log(`예상하지 못한 오류로 멈춥니다(${error.name})`);
    process.exit(1);
  });
  runMcp(process.env).catch((error: unknown) => {
    log(error instanceof ConfigError ? error.message : `시작하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'})`);
    process.exitCode = 1;
  });
}
