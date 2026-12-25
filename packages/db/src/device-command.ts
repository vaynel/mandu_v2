import { isAbsolute } from 'node:path';
import type pg from 'pg';
import { cancelEnrollmentCode, createEnrollmentCode, disconnectAgentDevice, listAgentDevices } from './devices.js';
import { UsageError } from './token-command.js';
import { writeAgentTokenFile } from './tokens.js';

/* 운영자 명령 "agent device"와 "agent enroll-code". 마이그레이션 계정으로만 실행된다.
   서버를 붙이고 끊는 일은 책임지는 사람이 화면에서 한다. 이 명령은 화면이 생기기 전과 화면을 쓸 수 없을 때의 수단이다.
   등록 코드의 원문은 명령의 인수로 받지 않는다. 이 명령이 만들어 파일에 쓰거나 한 번만 출력한다. */

export const DEVICE_USAGE = [
  '사용법: agent device list [<AI 계정 코드나 이름>]',
  '        agent device disconnect <AI 계정 코드나 이름> <서버 번호나 이름>',
  '        agent enroll-code <AI 계정 코드나 이름> (--name <새 서버의 이름> | --device <다시 붙일 서버의 번호나 이름>) [--out <파일의 절대 경로>]',
].join('\n');

const STATES = { live: '사용 중', expired: '토큰이 끝남(다시 붙여야 함)', disconnected: '끊음' } as const;

/** 밖에서 온 글(서버가 알려 준 호스트 이름)을 한 줄에 적을 때 제어 문자를 뺀다. */
const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

export async function runDeviceCommand(connection: pg.ClientConfig, args: readonly string[], print: (line: string) => void): Promise<void> {
  const [action, ...rest] = args;
  if (action === 'list') {
    if (rest.length > 1) throw new UsageError('Too many arguments');
    const devices = await listAgentDevices(connection, rest[0]);
    if (devices.length === 0) print('붙은 서버가 없습니다.');
    for (const device of devices) {
      print(
        `${device.deviceId}  ${device.displayName} (${device.accountId})  ${device.name}  ${STATES[device.state]}  붙은 때 ${device.createdAt.toISOString()}  마지막 사용 ${device.lastSeenAt.toISOString()}${device.reportedHost === '' ? '' : `  알려 준 호스트: ${plain(device.reportedHost)}`}${device.clientVersion === '' ? '' : `  명령 버전: ${device.clientVersion}`}`,
      );
    }
    return;
  }
  if (action === 'disconnect') {
    const [account, device, extra] = rest;
    if (account === undefined || device === undefined || extra !== undefined) throw new UsageError('Account or server is missing, or too many arguments');
    const disconnected = await disconnectAgentDevice(connection, account, device);
    print(disconnected === 0 ? '끊지 않은 서버 가운데 그런 서버가 없습니다.' : '서버를 끊었습니다. 그 서버의 토큰은 다음 요청부터 거절됩니다.');
    return;
  }
  throw new UsageError('Unknown action');
}

interface EnrollCodeArgs {
  account: string;
  target: { name: string } | { device: string };
  out?: string;
}

/** enroll-code의 인수를 읽는다. 모르는 옵션이나 값이 빠진 옵션이 있으면 아무것도 하지 않게 오류를 낸다. */
export function parseEnrollCodeArgs(args: readonly string[]): EnrollCodeArgs {
  const [account, ...rest] = args;
  if (account === undefined || account.startsWith('--')) throw new UsageError('Account is missing');
  let name: string | undefined;
  let device: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index];
    const value = rest[index + 1];
    // 잘못 붙여 넣은 값이 오류 글과 화면 기록에 남지 않게, 받은 값을 글에 싣지 않는다.
    if (value === undefined || (key !== '--name' && key !== '--device' && key !== '--out')) throw new UsageError('Unknown or incomplete option');
    if (key === '--name') name = value;
    else if (key === '--device') device = value;
    else {
      if (!isAbsolute(value)) throw new UsageError('--out must be an absolute path');
      out = value;
    }
  }
  if ((name === undefined) === (device === undefined)) throw new UsageError('Give exactly one of --name and --device');
  return { account, target: name !== undefined ? { name } : { device: device! }, ...(out === undefined ? {} : { out }) };
}

/**
 * 등록 코드를 만들고 출력할 줄을 print로 넘긴다.
 * 코드의 원문은 --out을 주지 않았을 때만, 마지막 줄로 한 번 출력한다. --out을 주면 파일(0600)에만 쓰고 출력하지 않는다.
 */
export async function runEnrollCodeCommand(connection: pg.ClientConfig, args: readonly string[], print: (line: string) => void): Promise<void> {
  const { account, target, out } = parseEnrollCodeArgs(args);
  const issued = await createEnrollmentCode(connection, account, target);
  print(`계정: ${issued.displayName} (${issued.accountId})`);
  print(`서버 이름: ${issued.deviceName}${'device' in target ? ' (다시 붙이기)' : ''}`);
  print(`만료: ${issued.expiresAt.toISOString()} (10분, 한 번만 쓸 수 있음)`);
  print('붙일 서버에서: node mandu.mjs enroll --url https://<Mandu 주소>  (코드는 물어볼 때 붙여 넣습니다. 명령의 인수로 주지 않습니다)');
  if (out === undefined) {
    print('아래 코드는 지금 한 번만 보입니다. 화면 기록에 남기지 마세요.');
    print(issued.code);
    return;
  }
  try {
    await writeAgentTokenFile(out, issued.code);
  } catch (error) {
    // 파일에 쓰지 못한 코드는 누구도 가질 수 없으므로 바로 취소한다.
    await cancelEnrollmentCode(connection, issued.enrollmentId);
    throw error;
  }
  print(`코드 파일: ${out} (쓴 뒤에는 지우세요)`);
}
