/* 화면에 보이지 않는 문자: 폭이 없거나 방향을 바꾸거나 빈칸처럼 보이는 문자.
   서버(mandu_private.strip_hidden)는 사람이 보낸 글에 이 문자가 있으면 거절한다. 빼면 본 글과 저장되는 글의 어순이 달라질 수 있어서다.
   그래서 화면은 적는 동안과 미리 채울 때 먼저 빼서, 보이는 글과 저장되는 글을 같게 한다. 목록은 서버와 함께 고친다. */
const HIDDEN =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\u{13430}-\u{1343F}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\u{1F000}-\u{1FAFF}]\ufe0f?)\u200d|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\u{1F000}-\u{1FAFF}])\ufe0f(?!\u20e3)/gu;

export const stripHidden = (text: string): string => text.replace(/\r\n?/g, '\n').replace(HIDDEN, '');

/** 두 줄이 눈에는 같아 보이는지 견줄 때 쓰는 값. 글자의 다른 표기(풀어 쓴 한글, 전각), 빈칸의 종류와 수를 하나로 모은다. */
const look = (text: string): string => stripHidden(text).normalize('NFKC').replace(/[\u200d\ufe0f]/g, '').replace(/\s+/g, ' ').trim();

/** 다르지만 눈에는 같아 보이는지. 모양이 닮은 다른 나라의 글자까지는 가리지 못한다. */
export const looksSame = (a: string, b: string): boolean => a !== b && look(a) === look(b);
