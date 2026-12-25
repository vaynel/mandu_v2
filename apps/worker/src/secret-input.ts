import type { ReadStream } from 'node:tty';

/* 비밀값 한 줄을 표준 입력으로 받는다. 등록 코드는 명령의 인수나 환경 변수로 받지 않는다(프로세스 목록과 셸 기록에 남는다).
   터미널이면 친 글자를 화면에 되비추지 않는다. 터미널이 아니면(파이프, 파일) 첫 줄을 읽는다. */

/** 받는 가장 긴 길이. 등록 코드는 53자다. */
const MAX_LENGTH = 256;
// 터미널이 붙여 넣은 글의 앞뒤에 붙이는 표시(bracketed paste). 값의 일부가 아니다.
const PASTE_MARKS = /\u001b\[20[01]~/g;

export class InputAborted extends Error {
  constructor() {
    super('input aborted');
    this.name = 'InputAborted';
  }
}

export function readSecretLine(prompt: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stderr): Promise<string> {
  const tty = input.isTTY === true ? (input as unknown as ReadStream) : null;
  return new Promise((resolve, reject) => {
    let text = '';
    const finish = (error?: Error) => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      if (tty !== null) {
        tty.setRawMode(false);
        output.write('\n');
      }
      input.pause();
      if (error !== undefined) reject(error);
      else resolve(text.replace(PASTE_MARKS, '').trim());
    };
    const onEnd = () => finish();
    const onError = () => finish(new InputAborted());
    const onData = (chunk: Buffer | string) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\n' || char === '\r' || char === '\u0004') return finish();
        // Ctrl-C. 원시 모드에서는 신호가 오지 않으므로 여기서 멈춘다.
        if (char === '\u0003') return finish(new InputAborted());
        if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
        else if (text.length < MAX_LENGTH) text += char;
      }
    };
    if (tty !== null) {
      output.write(prompt);
      // 원시 모드: 터미널이 친 글자를 되비추지 않는다.
      tty.setRawMode(true);
    }
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
    input.resume();
  });
}
