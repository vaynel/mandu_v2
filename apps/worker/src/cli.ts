#!/usr/bin/env node
// Node 버전을 다른 모듈보다 먼저 확인한다. 모자라면 안내하고 끝낸다.
import './node-version.js';
import { ManduApiError } from './client.js';
import { ConfigError, redact } from './config.js';
import { ENROLL_USAGE, explainEnrollFailure, runEnroll } from './enroll.js';
import { explain } from './errors.js';
import { log, runMcp } from './mcp.js';
import { InputAborted } from './secret-input.js';
import { runStatus, STATUS_USAGE } from './status.js';

/* `mandu` 명령.
     mandu enroll   이 서버를 AI 팀원 계정에 붙인다(일회용 등록 코드). 토큰 파일을 만든다
     mandu status   붙은 계정, 서버 이름, 토큰의 만료를 보여 준다
     mandu mcp      AI 도구가 띄우는 MCP 업무 도구(표준 입출력)
   `mandu worker`와 `mandu hook`은 워커를 만들 때 더한다.
   어느 명령도 등록 코드와 토큰을 인수나 환경 변수로 받지 않고, 표준 출력과 표준 오류에 싣지 않는다. */

const USAGE = [
  '사용법: mandu <enroll | status | mcp>',
  ENROLL_USAGE.replace('사용법: ', '  '),
  STATUS_USAGE.replace('사용법: ', '  '),
  '  mandu mcp',
  '    환경 변수 MANDU_URL(https 주소)과 MANDU_TOKEN_FILE(AI 팀원 토큰 파일의 절대 경로)이 필요합니다.',
].join('\n');

const [command, ...rest] = process.argv.slice(2);
const fail = (message: string, code = 1) => {
  process.stderr.write(`mandu: ${redact(message)}\n`);
  process.exitCode = code;
};

if (command === 'mcp' && rest.length === 0) {
  // 예상하지 못한 오류로 멈출 때도 내용을 표준 출력에 쓰지 않고, 표준 오류에는 종류만 남긴다.
  process.on('uncaughtException', (error) => {
    log(`예상하지 못한 오류로 멈춥니다(${error.name})`);
    process.exit(1);
  });
  runMcp(process.env).catch((error: unknown) => {
    log(error instanceof ConfigError ? error.message : `시작하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'})`);
    process.exitCode = 1;
  });
} else if (command === 'enroll') {
  runEnroll(rest).catch((error: unknown) => {
    if (error instanceof InputAborted) return fail('그만두었습니다. 아무것도 바꾸지 않았습니다.', 130);
    // 인수가 틀린 경우에만 사용법을 함께 보인다. 받은 인수는 다시 적지 않는다.
    if (error instanceof ConfigError && /인수|--url|--token-file/.test(error.message)) return fail(`${error.message}\n${ENROLL_USAGE}`, 2);
    return fail(explainEnrollFailure(error));
  });
} else if (command === 'status') {
  runStatus(rest, process.env).catch((error: unknown) => {
    if (error instanceof ConfigError) return fail(/인수/.test(error.message) ? `${error.message}\n${STATUS_USAGE}` : error.message, /인수/.test(error.message) ? 2 : 1);
    if (error instanceof ManduApiError) return fail(explain(error, 'read').message.replace(' 다시 시도하지 말고 사용자에게 알리세요.', ''));
    return fail(`확인하지 못했습니다(${error instanceof Error ? error.name : '알 수 없는 오류'}). Mandu 서버가 이 명령보다 오래됐을 수 있습니다.`);
  });
} else {
  process.stderr.write(`${USAGE}\n`);
  process.exitCode = 2;
}
