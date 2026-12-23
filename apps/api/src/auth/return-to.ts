const BASE = 'http://mandu.invalid';

/**
 * 로그인 후 돌아갈 곳. 같은 서비스 안의 경로만 허용하고 나머지는 첫 화면으로 바꾼다.
 * 외부 주소로 보내는 값(//host, /\\host, 제어 문자 등)을 막아 로그인 링크가 피싱에 쓰이지 않게 한다.
 * 한글처럼 응답 헤더에 그대로 실을 수 없는 글자는 주소 형식(%XX)으로 바꿔 돌려준다.
 */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  // 브라우저가 무시하거나 다르게 해석하는 제어 문자가 섞인 값은 받지 않는다.
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return '/';
  }

  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return '/';
  }
  if (url.origin !== BASE) return '/';
  // 점 경로를 정리한 결과가 다시 //로 시작하면 다른 호스트를 가리키게 된다.
  const path = `${url.pathname}${url.search}${url.hash}`;
  return /^\/[\x21-\x7e]*$/.test(path) && !path.startsWith('//') ? path : '/';
}
