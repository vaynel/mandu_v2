import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createClient } from './client.js';
import { loadConfig, readToken, redact } from './config.js';
import { scheduleRotation } from './rotate.js';
import { createServer } from './tools.js';

/* `mandu mcp`: 표준 입출력으로 도는 MCP 서버.
   - 표준 출력에는 MCP 메시지만 쓴다. 알림은 표준 오류로만 보낸다.
   - 시작할 때 설정과 토큰 파일을 확인하고, 잘못됐으면 시작하지 않는다. 토큰은 그 뒤에도 호출마다 다시 읽는다.
   - 시작할 때와 그 뒤 하루에 한 번 토큰의 만료를 보고, 10일 안이면 스스로 다음 토큰으로 바꾼다(rotate.ts). 실패해도 도구는 그대로 돈다.
   - 표준 오류에 쓰는 글에는 설정의 값과 토큰을 싣지 않는다. */

export function log(message: string): void {
  process.stderr.write(`mandu mcp: ${redact(message)}\n`);
}

export async function runMcp(env: Record<string, string | undefined>): Promise<void> {
  const config = loadConfig(env);
  // 토큰 파일이 없거나 남이 읽을 수 있으면 여기서 멈춘다. 읽은 값은 쓰지 않고 버린다.
  await readToken(config.tokenFile);
  const client = createClient(config);
  serveStdio(() => createServer(client), {
    // 통신 오류는 종류만 남긴다. 메시지의 내용은 남기지 않는다.
    onerror: (error) => log(`통신 오류(${error.name})`),
  });
  log('표준 입출력으로 시작했습니다.');
  // 도구가 뜨는 것을 기다리게 하지 않는다. 확인은 뒤에서 돌고, 실패는 종류만 표준 오류에 남긴다.
  scheduleRotation(config, client, log);
}
