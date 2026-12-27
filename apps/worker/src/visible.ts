/* 화면에 보이지 않는 문자: 폭이 없거나 방향을 바꾸거나 빈칸처럼 보이는 문자.
   모델에 넘기는 글에서 뺀다. 사람이 화면에서 보지 못한 글이 AI에게만 전달되지 않게 한다.
   목록은 서버(mandu_private.strip_hidden)와 화면(apps/web/src/lib/visible.ts)과 같다. 함께 고친다. 화면의 것과 같은지는 시험이 대조한다. */
const HIDDEN =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\u{13430}-\u{1343F}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\u{1F000}-\u{1FAFF}]\ufe0f?)\u200d|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\u{1F000}-\u{1FAFF}])\ufe0f(?!\u20e3)/gu;

export const stripHidden = (text: string): string => text.replace(/\r\n?/g, '\n').replace(HIDDEN, '');
