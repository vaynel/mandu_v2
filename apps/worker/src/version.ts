/* 명령의 버전과, 묶은 단일 파일(mandu.mjs)로 도는지. 묶을 때 scripts/bundle.mjs가 두 값을 채운다.
   버전은 등록할 때 서버에 알려 주고(뒤의 기능 협상을 위한 기록) `mandu status`가 보여 준다. */

declare const __MANDU_VERSION__: string | undefined;
declare const __MANDU_BUNDLED__: boolean | undefined;

export const CLIENT_VERSION: string = typeof __MANDU_VERSION__ === 'string' ? __MANDU_VERSION__ : '0.0.0-dev';
export const BUNDLED: boolean = typeof __MANDU_BUNDLED__ === 'boolean' ? __MANDU_BUNDLED__ : false;
