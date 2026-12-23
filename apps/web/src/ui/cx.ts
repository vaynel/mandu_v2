/** 클래스 이름을 이어 붙인다. 조건에 따라 빠지는 것은 false로 넘긴다. 검사는 이 함수의 인자를 읽는다. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** 키보드로 왔을 때의 테두리. 누르는 요소는 모두 이것을 쓴다. */
export const focusClass = 'outline-accent focus-visible:outline-2 focus-visible:outline-offset-2';

/** 손가락으로 누르는 기기에서는 누르는 요소의 높이를 44px 이상으로 한다. 작은 요소는 보이는 크기를 두고 위아래로 누르는 영역만 넓힌다. */
export const touchClass = 'pointer-coarse:min-h-touch';
export const touchAreaClass = 'relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2';
