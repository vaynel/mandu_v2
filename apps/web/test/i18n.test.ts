import { describe, expect, it } from 'vitest';
import { dateTimeFormatter, format, initialLang, particle } from '../src/lib/i18n-core.js';
import { en, ko } from '../src/lib/messages.js';

it.each(['ko', 'en'] as const)('%s 화면은 현지 연도가 다른 기한에만 연도를 표시한다', (lang) => {
  const formatTime = dateTimeFormatter(lang);
  const before = new Date(2026, 11, 31, 23, 59);
  const after = new Date(2027, 0, 1, 0, 1);
  expect(formatTime(after.toISOString(), before.getTime())).toContain('2027');
  expect(formatTime(before.toISOString(), after.getTime())).toContain('2026');
  expect(formatTime(after.toISOString(), after.getTime())).not.toContain('2027');
});

describe('particle', () => {
  it.each([
    ['박도현', '이/가', '박도현이'],
    ['서윤아', '이/가', '서윤아가'],
    ['구성원', '으로/로', '구성원으로'],
    ['관리자', '으로/로', '관리자로'],
    ['서울', '으로/로', '서울로'],
    ['한하람', '을/를', '한하람을'],
    ['서윤아', '을/를', '서윤아를'],
  ])('%s + %s = %s', (word, forms, expected) => {
    expect(particle(word, forms)).toBe(expected);
  });

  it('한글로 끝나지 않으면 두 형태를 함께 적는다', () => {
    expect(particle('Alice', '이/가')).toBe('Alice이(가)');
    expect(particle('Team 7', '으로/로')).toBe('Team 7(으)로');
    expect(particle('', '을/를')).toBe('을(를)');
  });
});

describe('format', () => {
  it('자리에 값을 넣고 한국어 조사는 앞말에 맞춘다', () => {
    expect(format('ko', 'projects.invitation.detail', { inviter: '박도현', role: '구성원', date: '12월 25일' })).toBe('박도현 님이 구성원으로 초대. 12월 25일 만료');
    expect(format('ko', 'members.remove.title', { name: '서윤아' })).toBe('서윤아 님을 제외할까요?');
    // 영문 이름 뒤에도 조사가 어색하지 않다.
    expect(format('ko', 'task.meta', { name: 'Alex Kim', date: '12월 23일' })).toBe('Alex Kim 님이 12월 23일에 등록');
    expect(format('en', 'members.remove.title', { name: 'Yuna' })).toBe('Remove Yuna?');
  });

  it('값이 없는 자리는 그대로 둔다', () => {
    expect(format('en', 'projects.count', {})).toBe('{count}');
  });

  it('값에 들어 있는 자리 표시는 다시 풀지 않는다', () => {
    expect(format('en', 'create.done', { project: '{project}{name}' })).toBe('Created project {project}{name}');
  });
});

describe('문구 목록', () => {
  it('한국어와 영어의 키와 자리 이름이 같다', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
    const slots = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((match) => match[1]).sort();
    for (const key of Object.keys(ko) as Array<keyof typeof ko>) {
      expect(slots(en[key]), key).toEqual(slots(ko[key]));
    }
  });

  it('문장 끝에 마침표를 찍지 않고 영어에 조사 표기가 섞이지 않는다', () => {
    for (const [key, text] of Object.entries(ko)) expect(text.endsWith('.'), key).toBe(false);
    for (const [key, text] of Object.entries(en)) {
      expect(text.endsWith('.'), key).toBe(false);
      expect(/\{\w+:/.test(text), key).toBe(false);
    }
  });
});

describe('initialLang', () => {
  it('고른 언어가 있으면 그것을 쓴다', () => {
    expect(initialLang('en', ['ko-KR'])).toBe('en');
    expect(initialLang('ko', ['en-US'])).toBe('ko');
  });

  it('처음이면 브라우저 언어를 따르고, 알 수 없으면 한국어로 시작한다', () => {
    expect(initialLang(null, ['en-US', 'ko-KR'])).toBe('ko');
    expect(initialLang(null, ['en-US'])).toBe('en');
    expect(initialLang('fr', ['ja-JP'])).toBe('en');
    expect(initialLang(null, [])).toBe('ko');
  });
});
