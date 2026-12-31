import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type APIRequestContext, type Browser, type BrowserContext, expect, type Page, request, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, migratorDb, testUserPassword } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { write } from './http.js';

/* 브라우저로 확인하는 화면 동작. 시험용 Keycloak의 로그인 화면을 실제로 거친다.
   화면을 이름과 역할(제목, 버튼, 입력 이름)로 찾으므로 보조 기술이 읽는 이름도 함께 확인된다. */

let owner: Pool;

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
});

test.afterAll(async () => {
  await owner.end();
});

/** 화면에서 난 스크립트 오류와 보안 정책 위반을 모은다. 시험 끝에 비어 있어야 한다. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // 로그인 전의 401은 정상 흐름이다.
    if (message.type() === 'error' && !message.text().includes('401')) errors.push(message.text());
  });
  return errors;
}

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: '조직 계정으로 로그인' }).click();
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(testUserPassword);
  await page.locator('#kc-login').click();
  await expect(page.getByRole('heading', { name: '프로젝트', level: 1 })).toBeVisible();
}

async function accountCode(page: Page): Promise<string> {
  const code = (await page.getByRole('region', { name: '내 계정 코드' }).locator('code').textContent()) ?? '';
  expect(code).toMatch(/^[0-9a-f-]{36}$/);
  return code;
}

async function allowCreating(page: Page): Promise<void> {
  await owner.query('update mandu.users set can_create_projects = true where public_id = $1', [await accountCode(page)]);
  await page.reload();
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '새 프로젝트' }).click();
  await page.getByLabel('이름').fill(name);
  await page.getByRole('button', { name: '만들기' }).click();
  await expectProject(page, name);
}

async function userPage(browser: Browser, username: string): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ locale: 'ko-KR' });
  const page = await context.newPage();
  const errors = watchErrors(page);
  await signIn(page, username);
  return { context, page, errors };
}

/** 프로젝트의 업무 화면에 들어왔는지: 왼쪽 메뉴에 그 프로젝트가 펼쳐져 있고 업무가 지금 화면이다. */
async function expectProject(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('navigation', { name: '프로젝트 메뉴' });
  await expect(menu.locator('details[open]')).toContainText(name);
  await expect(menu.getByRole('link', { name: '업무' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '업무', level: 1 })).toBeVisible();
}

/** 왼쪽 메뉴의 설정으로 들어가 구성원 탭을 연다. */
async function openMembers(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '설정' }).click();
  await page.getByRole('navigation', { name: '설정 화면' }).getByRole('link', { name: '구성원' }).click();
  await expect(page.getByRole('region', { name: '구성원' })).toBeVisible();
}

const unique = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

test('로그인 전에는 안내와 로그인 버튼이 보이고, 로그인하면 프로젝트 화면으로 온다', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/projects');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('업무마다 흐름이 보이고');
  await expect(page.getByText('Mandu는 비밀번호를 받지 않습니다')).toBeVisible();

  await signIn(page, 'frank');
  await expect(page.getByText('프랭크 시험')).toBeVisible();
  // 프로젝트도 생성 권한도 없는 계정에는 초대받는 방법을 알려 준다.
  await expect(page.getByText('아직 참여 중인 프로젝트가 없습니다')).toBeVisible();
  await expect(page.getByText('설치 운영자에게 생성 권한을 요청하세요')).toBeVisible();
  await expect(page.getByRole('button', { name: '새 프로젝트' })).toHaveCount(0);
  await accountCode(page);
  expect(errors).toEqual([]);
});

test('허용된 계정은 프로젝트를 만들고 소유자로 들어간다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  const name = unique('주문 서비스');

  // 이름 없이 만들면 입력 옆에서 이유를 알려 준다.
  await page.getByRole('button', { name: '새 프로젝트' }).click();
  await page.getByRole('button', { name: '만들기' }).click();
  await expect(page.getByRole('alert')).toContainText('이름은 1~120자');
  // 오류 문구는 입력의 설명으로 이어져, 입력에 들어가면 화면 읽기 프로그램이 함께 읽는다.
  await expect(page.getByLabel('이름')).toHaveAccessibleDescription(/이름은 1~120자/);
  const described = (await page.getByLabel('이름').getAttribute('aria-describedby'))!.split(' ')[0]!;
  await expect(page.locator(`[id="${described}"]`)).toHaveRole('alert');
  await page.getByRole('button', { name: '취소' }).click();

  await createProject(page, name);
  // 새 프로젝트는 업무 화면으로 열린다.
  await expect(page.getByText('아직 업무가 없습니다')).toBeVisible();
  await openMembers(page);
  const members = page.getByRole('region', { name: '구성원' });
  await expect(members.getByRole('row', { name: /앨리스 시험/ })).toContainText('소유자');
  await expect(members.getByRole('row', { name: /앨리스 시험/ })).toContainText('나');

  // 목록으로 돌아가면 방금 만든 프로젝트가 보이고, 주소로 바로 들어와도 열린다.
  await page.getByRole('link', { name: '모든 프로젝트와 초대' }).click();
  await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(name) }).click();
  await page.reload();
  await expectProject(page, name);
  expect(errors).toEqual([]);
});

test('계정 코드로 초대하고, 받은 사람이 수락하면 구성원이 되며, 역할을 바꾸고 제외할 수 있다', async ({ browser }) => {
  const alice = await userPage(browser, 'alice');
  const bob = await userPage(browser, 'bob');
  await allowCreating(alice.page);
  const name = unique('초대 화면 시험');
  await createProject(alice.page, name);
  await openMembers(alice.page);

  // 형식이 다른 코드는 보내기 전에 알려 준다.
  await alice.page.getByLabel('계정 코드').fill('bob@example.com');
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('alert')).toContainText('계정 코드 형식이 아닙니다');

  await alice.page.getByLabel('계정 코드').fill(await accountCode(bob.page));
  await alice.page.getByLabel('역할', { exact: true }).selectOption({ label: '팀원' });
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('밥 시험');
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('팀원으로 초대');

  // 받은 사람 화면
  await bob.page.reload();
  const invitation = bob.page.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: name });
  await expect(invitation).toContainText('앨리스 시험 님이 팀원으로 초대');
  await invitation.getByRole('button', { name: '수락' }).click();
  await expectProject(bob.page, name);
  await openMembers(bob.page);
  // 팀원에게는 초대와 관리 기능이 보이지 않는다.
  await expect(bob.page.getByRole('button', { name: '초대 보내기' })).toHaveCount(0);
  await expect(bob.page.getByRole('button', { name: '제외' })).toHaveCount(0);

  // 구성원이 된 뒤: 남이 만든 업무의 카드에는 상태 메뉴가 없고, 자기가 등록한 업무에는 있다.
  await alice.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await alice.page.getByRole('button', { name: '업무 등록' }).click();
  await alice.page.getByLabel('새 업무 제목').fill('소유자가 만든 업무');
  await alice.page.keyboard.press('Enter');
  await expect(alice.page.getByRole('region', { name: '할 일' }).getByRole('article')).toHaveCount(1);
  await openMembers(alice.page);

  // 소유자가 역할을 바꾼다.
  await alice.page.reload();
  await alice.page.getByLabel('밥 시험 역할').selectOption({ label: '팀장' });
  await expect(alice.page.getByRole('status').filter({ hasText: '밥 시험 님의 역할을 팀장으로 바꿨습니다' })).toBeVisible();
  await expect(alice.page.getByLabel('밥 시험 역할')).toHaveValue('admin');
  // 역할은 팀장과 팀원 두 가지뿐이다.
  await expect(alice.page.getByLabel('밥 시험 역할').getByRole('option')).toHaveText(['팀장', '팀원']);
  await alice.page.getByLabel('밥 시험 역할').selectOption({ label: '팀원' });
  await expect(alice.page.getByRole('status').filter({ hasText: '밥 시험 님의 역할을 팀원으로 바꿨습니다' })).toBeVisible();
  await expect(alice.page.getByLabel('밥 시험 역할')).toHaveValue('member');
  // 모바일 폭에서도 역할 선택은 지금 역할의 글이 보일 만큼의 폭을 지킨다. 표가 좁으면 옆으로 민다.
  await alice.page.setViewportSize({ width: 390, height: 844 });
  const roleBox = await alice.page.getByLabel('밥 시험 역할').boundingBox();
  expect(roleBox!.width).toBeGreaterThanOrEqual(88);
  await alice.page.setViewportSize({ width: 1280, height: 720 });

  // 역할이 바뀐 뒤 화면을 새로 읽는다.
  await bob.page.reload();
  await bob.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await expect(bob.page.getByRole('region', { name: '할 일' }).getByRole('article')).toContainText('소유자가 만든 업무');
  await expect(bob.page.getByRole('button', { name: '소유자가 만든 업무 상태 바꾸기' })).toHaveCount(0);
  await bob.page.getByRole('button', { name: '업무 등록' }).click();
  await bob.page.getByLabel('새 업무 제목').fill('구성원이 만든 업무');
  await bob.page.keyboard.press('Enter');
  await expect(bob.page.getByRole('button', { name: '구성원이 만든 업무 상태 바꾸기' })).toBeVisible();

  // 소유권을 넘기겠다고 요청했다가 취소한다. 받는 사람이 수락하기 전에는 아무것도 바뀌지 않는다.
  const bobRow = alice.page.getByRole('row', { name: /밥 시험/ });
  await bobRow.getByRole('button', { name: '소유권 넘기기' }).click();
  await alice.page.getByRole('dialog', { name: '밥 시험 님에게 소유권을 넘길까요?' }).getByRole('button', { name: '소유권 넘기기' }).click();
  const sent = alice.page.getByRole('region', { name: '보낸 초대' });
  await expect(sent).toContainText('소유권 이전 요청');
  await bob.page.goto('/');
  await expect(bob.page.getByRole('region', { name: '받은 초대' })).toContainText('앨리스 시험 님이 소유권을 넘기려고 합니다');
  await sent.getByRole('button', { name: '취소' }).click();
  await expect(sent).not.toContainText('소유권 이전 요청');
  // 받는 사람은 보던 프로젝트 화면으로 돌아간다.
  await bob.page.goBack();
  await expect(bob.page.getByRole('region', { name: '할 일' })).toBeVisible();
  await expect(alice.page.getByRole('row', { name: /앨리스 시험/ })).toContainText('소유자');

  // 제외는 한 번 더 묻고, Esc로 닫으면 아무 일도 일어나지 않는다.
  await bobRow.getByRole('button', { name: '제외' }).click();
  const dialog = alice.page.getByRole('dialog', { name: '밥 시험 님을 제외할까요?' });
  await expect(dialog).toBeVisible();
  await alice.page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(bobRow).toBeVisible();

  await bobRow.getByRole('button', { name: '제외' }).click();
  await alice.page.getByRole('dialog').getByRole('button', { name: '제외' }).click();
  await expect(alice.page.getByRole('row', { name: /밥 시험/ })).toHaveCount(0);

  // 제외된 사람이 화면을 다시 열면 프로젝트를 볼 수 없다.
  await bob.page.reload();
  await expect(bob.page.getByText('불러오지 못했습니다')).toBeVisible();
  await expect(bob.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByText(name)).toHaveCount(0);

  expect(alice.errors).toEqual([]);
  expect(bob.errors.filter((text) => !text.includes('403'))).toEqual([]);
  await alice.context.close();
  await bob.context.close();
});

test('소유자가 보관하면 읽기만 되고 복원하면 다시 초대할 수 있다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('보관 화면 시험'));
  const settings = page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '설정' });

  // 보관은 설정의 일반 탭에 있다.
  await settings.click();
  await page.getByRole('button', { name: '보관', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '보관' }).click();
  await expect(page.getByRole('note')).toContainText('보관된 프로젝트입니다');
  await page.getByRole('navigation', { name: '설정 화면' }).getByRole('link', { name: '구성원' }).click();
  await expect(page.getByRole('region', { name: '구성원' })).toBeVisible();
  await expect(page.getByRole('button', { name: '초대 보내기' })).toHaveCount(0);
  await page.getByRole('navigation', { name: '설정 화면' }).getByRole('link', { name: '일반' }).click();

  await page.getByRole('button', { name: '복원' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await page.getByRole('navigation', { name: '설정 화면' }).getByRole('link', { name: '구성원' }).click();
  await expect(page.getByRole('button', { name: '초대 보내기' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('왼쪽 메뉴에 참여 중인 프로젝트가 나오고, 프로젝트마다 대시보드, 업무, 팀, Wiki, 설정을 연다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  const name = unique('메뉴 시험');
  await createProject(page, name);
  const menu = page.getByRole('navigation', { name: '프로젝트 메뉴' });
  const current = menu.locator('details[open]');

  // 지금 프로젝트만 펼쳐져 있고 메뉴 다섯 개가 시안의 순서대로 나온다.
  await expect(current).toHaveCount(1);
  await expect(current.getByRole('link')).toHaveText(['대시보드', '업무', '팀', 'Wiki', '설정']);

  // 대시보드의 제목은 화면 읽기 프로그램에만 읽힌다. 새 프로젝트에는 처리할 사항과 업무가 없다.
  await menu.getByRole('link', { name: '대시보드' }).click();
  await expect(page.getByRole('heading', { name: '대시보드', level: 1 })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('처리할 사항이 없습니다');
  await expect(page.getByRole('region', { name: '업무', exact: true })).toContainText('등록한 업무가 없습니다');
  await expect(menu.getByRole('link', { name: '대시보드' })).toHaveAttribute('aria-current', 'page');

  // AI 팀원이 없는 새 프로젝트의 팀 화면은 역할을 정하는 방법을 안내한다.
  await menu.getByRole('link', { name: '팀' }).click();
  await expect(page.getByRole('heading', { name: '팀', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: '페르소나', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('구성원에서 AI 팀원을 추가하면 역할을 정할 수 있습니다')).toBeVisible();
  await expect(menu.getByRole('link', { name: '팀' })).toHaveAttribute('aria-current', 'page');

  // Wiki에는 문서의 종류마다 묶음이 있다.
  await menu.getByRole('link', { name: 'Wiki' }).click();
  await expect(page.getByRole('main').getByRole('region')).toHaveCount(3);
  await expect(menu.getByRole('link', { name: 'Wiki' })).toHaveAttribute('aria-current', 'page');

  // 설정의 일반 탭에는 프로젝트 정보와 소유자의 삭제 요청이 따로 있다.
  await menu.getByRole('link', { name: '설정' }).click();
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: '프로젝트', exact: true })).toContainText(name);
  await expect(page.getByRole('region', { name: '프로젝트 삭제 요청', exact: true }).getByRole('button', { name: '영향 범위 확인' })).toBeVisible();
  // 내 계정 탭에는 표시 언어, 계정 코드와 로그아웃이 있다.
  await page.getByRole('navigation', { name: '설정 화면' }).getByRole('link', { name: '내 계정' }).click();
  await expect(page.getByLabel('표시 언어')).toHaveValue('ko');
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible();
  // 상단에는 로그아웃 버튼을 두지 않는다.
  await expect(page.getByRole('banner').getByRole('button', { name: '로그아웃' })).toHaveCount(0);

  // 상단: 내 결정함이 열리고(내용은 아래의 결정함 시험에서 따로 확인한다. 이 계정은 다른 시험과 함께 쓴다), 검색은 준비 중이고, 알림 창은 Esc로 닫힌다. 빈 알림은 아래 전용 계정으로 확인한다.
  await page.getByRole('link', { name: '내 결정함' }).click();
  await expect(page.getByRole('heading', { name: '내 결정함', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: '내 결정함' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: '알림' }).click();
  await expect(page.getByRole('dialog', { name: /알림/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: /알림/ })).toHaveCount(0);
  await page.getByRole('link', { name: '업무, 문서, 단계 검색' }).click();
  await expect(page.getByRole('heading', { name: '검색', level: 1 })).toBeVisible();

  // 프로젝트 밖의 화면에서도 왼쪽 메뉴로 프로젝트에 돌아간다.
  await menu.locator('summary', { hasText: name }).click();
  await menu.locator('details[open]').getByRole('link', { name: '업무' }).click();
  await expectProject(page, name);

  // 주소로 바로 들어와도 같은 화면이 열린다.
  await page.goto(`${new URL(page.url()).pathname}/wiki`);
  await expect(page.getByRole('heading', { name: 'Wiki', level: 1 })).toBeVisible();
  await expect(menu.locator('details[open]')).toContainText(name);
  expect(errors).toEqual([]);
});

test('표시 언어는 설정에서 바꾸고, 다시 열어도 유지된다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'carol');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  // 상단에는 언어 전환이 없다.
  await expect(page.getByRole('button', { name: 'EN' })).toHaveCount(0);

  await page.getByRole('link', { name: '내 설정' }).click();
  await expect(page.getByRole('heading', { name: '내 설정', level: 1 })).toBeVisible();
  await page.getByLabel('표시 언어').selectOption('en');
  await expect(page.getByRole('heading', { name: 'My settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  // 사용자가 쓴 이름은 번역하지 않는다.
  await expect(page.getByRole('region', { name: 'Account' })).toContainText('캐럴 시험');

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'My settings' }).click();
  await page.getByLabel('Display language').selectOption('ko');
  await expect(page.getByRole('heading', { name: '내 설정', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('업무를 한 줄로 등록하고, 책임자를 정해 시작한 뒤 칸반에서 완료로 옮긴다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('업무 화면 시험'));

  // 한 줄 등록은 입력란을 그대로 두어 이어서 적을 수 있다.
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('로그인 화면 만들기');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('로그인 화면 만들기 업무를 등록했습니다');
  await page.getByLabel('새 업무 제목').fill('칸반 화면 만들기');
  await page.keyboard.press('Enter');
  const todo = page.getByRole('region', { name: '할 일' });
  await expect(todo.getByRole('article')).toHaveCount(2);

  // 카드 메뉴는 키보드로 쓴다: 열리면 첫 줄이 포커스를 받고, 화살표로 옮기며, Esc로 닫으면 여는 단추로 포커스가 돌아간다.
  const cardMenu = page.getByRole('button', { name: '로그인 화면 만들기 상태 바꾸기' });
  await cardMenu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: '시작' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(cardMenu).toBeFocused();
  // Tab으로 메뉴 밖으로 나가면 닫힌다.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: '시작' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);

  // 책임자 없이 시작하면 이유를 알려 주고 카드는 제자리에 있다.
  await page.getByRole('button', { name: '로그인 화면 만들기 상태 바꾸기' }).click();
  await page.getByRole('menuitem', { name: '시작' }).click();
  await expect(page.getByRole('status')).toContainText('책임자를 정한 뒤에 시작할 수 있습니다');
  await expect(todo.getByRole('article')).toHaveCount(2);

  // 상세에서 책임자와 마감일을 정하고 바로 시작한다.
  await todo.getByRole('link', { name: '로그인 화면 만들기' }).click();
  await expect(page.getByRole('heading', { name: '로그인 화면 만들기', level: 1 })).toBeVisible();
  // 작업 결과는 따로 탭에 있다. 바뀐 곳의 주소와 실제 값을 적는다.
  await page.getByRole('tab', { name: '작업 결과' }).click();
  const result = page.getByRole('region', { name: '작업 결과' });
  await expect(result).toContainText('작업 결과를 아직 적지 않았습니다');
  await result.getByRole('button', { name: '결과 적기' }).click();
  await result.getByRole('textbox', { name: '작업 결과' }).fill('[바로 가서 보기]\nhttps://example.com/login 에서 본다\n\n[잰 값]\n  항목        값\n  응답 시간    120ms\n\n[남은 것]\n3. 셋째부터 적은 항목\n4. 넷째 항목');
  await result.getByRole('button', { name: '저장' }).click();
  // 저장하면 읽는 화면으로 돌아온다. 소제목은 굵게, 주소는 링크로, 줄과 칸을 맞춘 자료는 적은 그대로, 번호는 적은 번호로 보인다.
  await expect(result.getByRole('heading', { name: '바로 가서 보기' })).toBeVisible();
  await expect(result.getByRole('link', { name: 'https://example.com/login' })).toHaveAttribute('target', '_blank');
  await expect(result.locator('pre')).toHaveText('  항목        값\n  응답 시간    120ms');
  await expect(result.getByRole('listitem').first()).toHaveAttribute('value', '3');

  // 내용은 평소에 읽는 화면이고, "고치기"를 눌러야 입력란이 된다.
  await page.getByRole('tab', { name: '내용' }).click();
  await expect(page.getByRole('textbox', { name: '목표' })).toHaveCount(0);
  await page.getByRole('button', { name: '고치기' }).click();
  await page.getByLabel('목표', { exact: true }).fill('조직 계정으로 로그인할 수 있다');
  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await page.getByLabel('우선순위', { exact: true }).selectOption({ label: '높음' });
  await page.getByLabel('마감일', { exact: true }).fill('2020-01-02');
  await page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' }).click();
  await expect(page.getByRole('status')).toContainText('시작했습니다');
  // 상세에는 업무 흐름도가 있고, 지금 단계를 글로도 알려 준다.
  await expect(page.getByRole('region', { name: '업무 흐름' }).getByRole('img')).toHaveAttribute('aria-label', '3단계 가운데 요건 확정');
  await expect(page.getByLabel('목표', { exact: true })).toHaveValue('조직 계정으로 로그인할 수 있다');
  // 입력란을 닫으면 읽는 화면으로 돌아온다.
  await page.getByRole('region', { name: '내용' }).getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('region', { name: '목표' })).toContainText('조직 계정으로 로그인할 수 있다');

  // 칸반으로 돌아오면 진행 중에 있고, 지난 마감일은 지연으로 보인다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  const active = page.getByRole('region', { name: '진행 중' });
  await expect(active.getByRole('article')).toContainText('로그인 화면 만들기');
  await expect(active.getByRole('article')).toContainText('앨리스 시험');
  await expect(active.getByRole('article').getByRole('img', { name: '우선순위 높음' })).toBeVisible();
  await expect(active.getByRole('article')).toContainText('지연');

  // 카드 메뉴는 키보드로도 쓴다: 열고, Esc로 닫고, 다시 열어 완료를 고른다.
  const menu = page.getByRole('button', { name: '로그인 화면 만들기 상태 바꾸기' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Enter');
  // 열을 건너뛰지 않고 단계를 하나씩 넘긴다: 요건 확정 → 작업 → 리뷰 → 완료.
  await page.getByRole('menuitem', { name: '다음 단계: 작업' }).click();
  await expect(active.getByRole('article').getByRole('list', { name: '단계' })).toContainText('현재: 작업');
  await menu.click();
  await page.getByRole('menuitem', { name: '다음 단계: 리뷰' }).click();
  const review = page.getByRole('region', { name: '리뷰 중' });
  await expect(review.getByRole('article')).toContainText('로그인 화면 만들기');
  // 리뷰에서는 통과시키거나 작업으로 되돌린다.
  await menu.click();
  await expect(page.getByRole('menuitem')).toHaveText(['통과하고 완료', '수정 요청: 작업으로 되돌리기']);
  await page.getByRole('menuitem', { name: '통과하고 완료' }).click();
  await expect(page.getByRole('region', { name: '완료' }).getByRole('article')).toContainText('로그인 화면 만들기');
  // 끝난 업무에는 마감 대신 끝낸 날짜가 보인다.
  await expect(page.getByRole('region', { name: '완료' }).getByRole('article')).toContainText('완료');
  await expect(page.getByRole('region', { name: '완료' }).getByRole('article')).not.toContainText('지연');

  // 새로 고쳐도 같은 상태이고, 목록 보기도 같은 내용을 보여 준다.
  await page.reload();
  await expect(page.getByRole('region', { name: '완료' }).getByRole('article')).toContainText('로그인 화면 만들기');
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).click();
  const rows = page.getByRole('table').getByRole('row');
  await expect(rows.filter({ hasText: '로그인 화면 만들기' })).toContainText('앨리스 시험');
  await expect(rows.filter({ hasText: '칸반 화면 만들기' })).toContainText('미배정');
  await page.reload();
  await expect(page.getByRole('table')).toContainText('칸반 화면 만들기');
  // 책임자 없이 시작하려다 거절된 요청(400)만 콘솔에 남는다.
  expect(errors.filter((text) => !text.includes('400'))).toEqual([]);
});

test('흐름도의 단계를 키보드나 마우스로 고르면 책임자와, 넘기거나 돌려보낸 사람과 시각이 그림 아래에 펼쳐진다', async ({ page, browser }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  const project = unique('단계 정보 시험');
  await createProject(page, project);
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('단계 정보 보기');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '단계 정보 보기' }).click();
  await expect(page.getByRole('heading', { name: '단계 정보 보기', level: 1 })).toBeVisible();

  const flow = page.getByRole('region', { name: '업무 흐름' });
  const act = (name: string) => page.getByRole('group', { name: '상태' }).getByRole('button', { name });
  // 시작 전에는 모든 단계가 아직 오지 않은 단계다.
  await flow.getByRole('button', { name: '요건 확정: 예정' }).click();
  await expect(flow.getByRole('region', { name: '요건 확정 단계 정보' })).toContainText('아직 오지 않은 단계입니다');

  // 작업 결과를 적고 시작해 리뷰까지 넘긴 뒤, 리뷰에서 한 번 돌려보내고 다시 넘겨 통과시킨다.
  await page.getByRole('tab', { name: '작업 결과' }).click();
  await page.getByRole('region', { name: '작업 결과' }).getByRole('button', { name: '결과 적기' }).click();
  await page.getByRole('region', { name: '작업 결과' }).getByRole('textbox', { name: '작업 결과' }).fill('화면에서 확인함');
  await page.getByRole('region', { name: '작업 결과' }).getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await act('시작').click();
  await expect(page.getByRole('status')).toContainText('시작했습니다');

  // 지금 단계는 책임자와 이 단계에 온 시각이 나온다. 고른 단계는 단추가 펼쳐진 상태로 읽힌다.
  const req = flow.getByRole('button', { name: '요건 확정: 현재' });
  await expect(req).toHaveAttribute('aria-expanded', 'true');
  const reqDetail = flow.getByRole('region', { name: '요건 확정 단계 정보' });
  await expect(reqDetail).toContainText('책임자');
  await expect(reqDetail).toContainText('앨리스 시험');
  await expect(reqDetail).toContainText('이 단계에 온 시각');
  // 같은 단계를 다시 고르면 닫힌다.
  await req.click();
  await expect(reqDetail).toHaveCount(0);
  await expect(req).toHaveAttribute('aria-expanded', 'false');

  await act('다음 단계: 작업').click();
  await expect(page.getByRole('status')).toContainText('작업 단계로 넘어갔습니다');
  await act('다음 단계: 리뷰').click();
  await expect(page.getByRole('status')).toContainText('리뷰 단계로 넘어갔습니다');
  await act('수정 요청: 작업으로 되돌리기').click();
  await expect(page.getByRole('status')).toContainText('작업 단계로 되돌렸습니다');
  // 돌려보낸 판단 단계는 다시 올 단계이지만 돌려보낸 기록은 남아 있다.
  await flow.getByRole('button', { name: '리뷰 (판단 단계): 예정' }).click();
  await expect(flow.getByRole('region', { name: '리뷰 단계 정보' }).getByRole('listitem')).toHaveText([/수정 요청.*앨리스 시험.*작업으로 되돌림/]);
  await act('다음 단계: 리뷰').click();
  await expect(page.getByRole('status')).toContainText('리뷰 단계로 넘어갔습니다');
  await act('통과하고 완료').click();
  await expect(page.getByRole('status')).toContainText('완료했습니다');

  // 키보드: 단추에 포커스를 두고 Enter로 열고 Space로 닫는다.
  const review = flow.getByRole('button', { name: '리뷰 (판단 단계): 끝남' });
  await expect(review).toHaveAttribute('aria-expanded', 'true');
  await review.focus();
  await page.keyboard.press('Space');
  await expect(flow.getByRole('region', { name: '리뷰 단계 정보' })).toHaveCount(0);
  await page.keyboard.press('Enter');
  const reviewDetail = flow.getByRole('region', { name: '리뷰 단계 정보' });
  await expect(reviewDetail).toContainText('판단');
  await expect(reviewDetail).toContainText('끝남');
  // 판단 단계는 통과와 수정 요청으로 돌아간 기록이 최근 것부터 나온다. 누가 언제 했는지 함께 적는다.
  await expect(reviewDetail.getByRole('listitem')).toHaveText([/통과.*앨리스 시험.*업무를 완료함/, /수정 요청.*앨리스 시험.*작업으로 되돌림/]);
  await expect(reviewDetail.getByRole('listitem').first().locator('time')).toHaveText(/\d{1,2}:\d{2}/);
  await expect(reviewDetail.getByRole('listitem').first().locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expect(review).toHaveAttribute('aria-controls', (await reviewDetail.getAttribute('id'))!);

  // 키보드로 앞 단계로 옮겨 가 고른다. 지난 작업 단계는 넘긴 사람과 시각이 넘긴 횟수만큼 나온다.
  await page.keyboard.press('Shift+Tab');
  await expect(flow.getByRole('button', { name: '작업: 끝남' })).toBeFocused();
  await page.keyboard.press('Enter');
  const workDetail = flow.getByRole('region', { name: '작업 단계 정보' });
  await expect(workDetail.getByRole('listitem')).toHaveText([/넘김.*앨리스 시험.*리뷰로 넘김/, /넘김.*앨리스 시험.*리뷰로 넘김/]);
  await expect(reviewDetail).toHaveCount(0);
  // 그림은 그대로 그림으로 읽힌다.
  await expect(flow.getByRole('img')).toHaveAttribute('aria-label', '3단계를 모두 마침');

  // 손가락으로 누르는 좁은 화면: 누르는 곳이 44px 이상이고, 눌러서 펼친 뒤에도 화면이 가로로 밀리지 않는다.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'ko-KR' });
  const phone = await context.newPage();
  await signIn(phone, 'alice');
  await phone.goto(new URL(page.url()).pathname);
  const phoneFlow = phone.getByRole('region', { name: '업무 흐름' });
  const target = phoneFlow.getByRole('button', { name: '리뷰 (판단 단계): 끝남' });
  const box = (await target.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await target.tap();
  await expect(phoneFlow.getByRole('region', { name: '리뷰 단계 정보' }).getByRole('listitem')).toHaveCount(2);
  expect(await phone.evaluate('document.documentElement.scrollWidth')).toBe(390);
  await context.close();
  expect(errors).toEqual([]);
});

test('칸반에서 카드를 끌어 옮기고 순서를 바꾼다. 갈 수 없는 열에는 놓이지 않는다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('끌어 옮기기 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  for (const title of ['첫째 업무', '둘째 업무', '셋째 업무']) {
    await page.getByLabel('새 업무 제목').fill(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: title })).toBeVisible();
  }
  await page.getByRole('button', { name: '닫기' }).click();
  const todo = page.getByRole('region', { name: '할 일' });
  const active = page.getByRole('region', { name: '진행 중' });
  const card = (title: string) => page.getByRole('article').filter({ hasText: title });
  await expect(todo.getByRole('article').getByRole('heading')).toHaveText(['첫째 업무', '둘째 업무', '셋째 업무']);

  // 같은 열 안에서는 놓은 카드 앞으로 순서가 바뀌고, 새로 고쳐도 그대로다.
  await card('셋째 업무').dragTo(card('첫째 업무'));
  await expect(todo.getByRole('article').getByRole('heading')).toHaveText(['셋째 업무', '첫째 업무', '둘째 업무']);
  await page.reload();
  await expect(todo.getByRole('article').getByRole('heading')).toHaveText(['셋째 업무', '첫째 업무', '둘째 업무']);

  // 책임자가 없으면 시작할 수 없어 제자리에 남는다.
  await card('첫째 업무').dragTo(active);
  await expect(page.getByRole('status')).toContainText('책임자를 정한 뒤에 시작할 수 있습니다');
  await expect(todo.getByRole('article')).toHaveCount(3);

  // 책임자를 정한 업무는 진행 중으로 끌어 시작한다.
  await card('첫째 업무').getByRole('link').click();
  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.getByRole('link', { name: '업무 목록' }).click();
  await card('첫째 업무').dragTo(active);
  await expect(active.getByRole('article')).toContainText('첫째 업무');
  await expect(active.getByRole('article').getByRole('list', { name: '단계' })).toContainText('현재: 요건 확정');

  // 단계를 건너뛰어 완료 열에 놓을 수는 없다.
  await card('첫째 업무').dragTo(page.getByRole('region', { name: '완료' }));
  await expect(page.getByRole('status')).toContainText('지금 단계에서는 그 열로 옮길 수 없습니다');
  await expect(active.getByRole('article')).toContainText('첫째 업무');

  // 첫 단계에서는 할 일로 다시 끌어 되돌릴 수 있다.
  await card('첫째 업무').dragTo(todo);
  await expect(todo.getByRole('article')).toHaveCount(3);
  expect(errors.filter((text) => !text.includes('400'))).toEqual([]);
});

test('검색어와 필터로 업무를 거르고, 보기를 바꾸거나 새로 고쳐도 유지된다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('필터 화면 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  for (const title of ['로그인 화면 만들기', '로그인 오류 고치기', '달력 보기 만들기']) {
    await page.getByLabel('새 업무 제목').fill(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: title })).toBeVisible();
  }
  await page.getByRole('button', { name: '닫기' }).click();
  // 하나는 내가 맡고 우선순위를 높인다.
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '로그인 오류 고치기' }).click();
  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await page.getByLabel('우선순위', { exact: true }).selectOption({ label: '긴급' });
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.getByRole('link', { name: '업무 목록' }).click();

  const cards = page.getByRole('article');
  const search = page.getByRole('search');
  await expect(cards).toHaveCount(3);

  // 검색어
  await search.getByLabel('업무 검색').fill('로그인');
  await expect(cards).toHaveCount(2);
  await expect(search.getByRole('status')).toHaveText('3건 중 2건');
  // 필터를 더하면 둘 다 맞는 것만 남는다.
  await search.getByLabel('담당자').selectOption({ label: '내가 맡은 업무' });
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('로그인 오류 고치기');
  await expect(page).toHaveURL(/q=.*owner=me/);

  // 목록과 달력으로 바꿔도, 새로 고쳐도 그대로다.
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).click();
  await expect(search.getByLabel('업무 검색')).toHaveValue('로그인');
  await expect(page.getByRole('table').getByRole('link')).toHaveText(['로그인 오류 고치기']);
  await page.reload();
  await expect(page.getByRole('table').getByRole('link')).toHaveText(['로그인 오류 고치기']);
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '달력' }).click();
  await expect(search.getByLabel('담당자')).toHaveValue('me');
  await expect(page.getByRole('region', { name: '마감 미정' }).getByRole('link')).toHaveText(['로그인 오류 고치기']);

  // 맞는 것이 없으면 필터를 지우는 길을 보여 준다.
  await search.getByLabel('우선순위').selectOption({ label: '낮음' });
  await expect(page.getByText('조건에 맞는 업무가 없습니다')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: '필터 지우기' }).last().click();
  await expect(page.getByRole('region', { name: '마감 미정' }).getByRole('link')).toHaveCount(3);
  await expect(search.getByLabel('업무 검색')).toHaveValue('');

  // 다른 화면에 갔다 오면 검색어와 필터는 지워져 있다.
  await page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '대시보드' }).click();
  await page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await expect(page.getByRole('article')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('달력에서 업무를 다른 날짜로 끌면 마감일이 바뀌고 칸반에도 같은 날짜가 보인다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('달력 화면 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('배포 준비');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '배포 준비' }).click();
  // 이번 달 10일을 마감으로 정한다.
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' }).format(new Date());
  await page.getByLabel('마감일', { exact: true }).fill(`${month}-10`);
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  await page.getByRole('link', { name: '업무 목록' }).click();
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '달력' }).click();

  // 날짜 칸은 화면 읽기 프로그램이 읽는 날짜(예: 12월 10일 수요일)로 찾는다. 앞뒤 달의 날은 달이 달라 걸리지 않는다.
  const cell = (day: number) => page.getByRole('gridcell', { name: new RegExp(`^${Number(month.slice(5))}월 ${day}일`) });
  await expect(cell(10).getByRole('link', { name: '배포 준비' })).toBeVisible();
  await expect(page.getByRole('region', { name: '마감 미정' })).toContainText('마감일이 없는 업무가 없습니다');
  // 달력은 요일 줄과 한 주마다 한 줄로 읽힌다. 줄마다 칸이 일곱 개다.
  const rows = page.getByRole('grid').getByRole('row');
  const days = await page.getByRole('grid').getByRole('gridcell').count();
  expect(days % 7).toBe(0);
  await expect(rows).toHaveCount(1 + days / 7);
  await expect(rows.first().getByRole('columnheader')).toHaveCount(7);
  await expect(rows.nth(1).getByRole('gridcell')).toHaveCount(7);

  await cell(10).getByRole('link', { name: '배포 준비' }).dragTo(cell(17));
  await expect(cell(17).getByRole('link', { name: '배포 준비' })).toBeVisible();
  await expect(cell(10).getByRole('link', { name: '배포 준비' })).toHaveCount(0);

  // 새로 고쳐도 그대로이고, 업무 상세에도 같은 날짜가 저장돼 있다.
  await page.reload();
  await expect(cell(17).getByRole('link', { name: '배포 준비' })).toBeVisible();
  await cell(17).getByRole('link', { name: '배포 준비' }).click();
  await expect(page.getByLabel('마감일', { exact: true })).toHaveValue(`${month}-17`);

  // 달을 넘기면 그 달에는 없다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '달력' }).click();
  await page.getByRole('button', { name: '다음 달' }).click();
  await expect(page.getByRole('grid').getByRole('link', { name: '배포 준비' })).toHaveCount(0);
  await page.getByRole('button', { name: '이번 달' }).click();
  await expect(cell(17).getByRole('link', { name: '배포 준비' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('하위 업무가 끝나야 상위 업무를 완료할 수 있고, 취소한 업무는 사유와 함께 다시 연다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('하위 업무 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('결제 서비스 이전');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 서비스 이전' }).click();

  await page.getByRole('tab', { name: /하위 업무/ }).click();
  const subtasks = page.getByRole('region', { name: '하위 업무' });
  await subtasks.getByLabel('새 하위 업무 제목').fill('데이터 옮기기');
  await page.keyboard.press('Enter');
  await expect(subtasks.getByRole('link', { name: /데이터 옮기기/ })).toBeVisible();

  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  const actions = page.getByRole('group', { name: '상태' });
  await actions.getByRole('button', { name: '시작' }).click();
  await actions.getByRole('button', { name: '다음 단계: 작업' }).click();
  // 작업 결과가 없으면 리뷰로 넘길 수 없다. 이유를 알려 주고 바로 결과를 적을 수 있게 입력란을 연다.
  await actions.getByRole('button', { name: '다음 단계: 리뷰' }).click();
  await expect(page.getByRole('status').filter({ hasText: '작업 결과를 적어야 리뷰로 넘길 수 있습니다' })).toBeVisible();
  // 작업 결과 탭이 열리고 바로 적을 수 있다.
  await expect(page.getByRole('tab', { name: '작업 결과' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('textbox', { name: '작업 결과' }).fill('옮긴 자료 수를 확인했다');
  await page.getByRole('region', { name: '작업 결과' }).getByRole('button', { name: '저장' }).click();
  await expect(page.getByRole('region', { name: '작업 결과' })).toContainText('옮긴 자료 수를 확인했다');
  await actions.getByRole('button', { name: '다음 단계: 리뷰' }).click();
  // 하위 업무가 남아 있으면 완료 버튼을 내놓지 않고 이유를 알려 준다. 되돌리는 것은 할 수 있다.
  await expect(page.getByRole('note').filter({ hasText: '끝나지 않은 하위 업무가 있어 완료할 수 없습니다' })).toBeVisible();
  await expect(actions.getByRole('button', { name: '통과하고 완료' })).toHaveCount(0);
  await expect(actions.getByRole('button')).toHaveCount(1);

  // 칸반에는 상위 업무만 카드로 나오고 하위 업무는 진행 수로 보인다. 목록에서는 상위 업무 아래에 들여 쓴다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  // 리뷰 단계에서 완료가 막혔으므로 상위 업무는 리뷰 중 열에 있다.
  const parentCard = page.getByRole('region', { name: '리뷰 중' }).getByRole('article');
  await expect(parentCard).toContainText('하위 업무 0/1');
  // 하위 업무는 따로 카드가 되지 않는다. 상위 업무의 카드에서 펼치면 제목과 상태가 보인다.
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(parentCard.getByRole('link', { name: '데이터 옮기기' })).toBeHidden();
  await parentCard.getByText('하위 업무 0/1').click();
  await expect(parentCard.getByRole('link', { name: '데이터 옮기기' })).toBeVisible();
  await expect(parentCard.getByRole('listitem').filter({ hasText: '데이터 옮기기' })).toContainText('할 일');
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).click();
  await expect(page.getByRole('row').filter({ hasText: '데이터 옮기기' })).toContainText('할 일');
  // 목록에서는 상위 업무 줄에서 하위 업무를 접고 펼 수 있다.
  await page.getByRole('button', { name: '결제 서비스 이전의 하위 업무 접기' }).click();
  await expect(page.getByRole('row').filter({ hasText: '데이터 옮기기' })).toHaveCount(0);
  await page.getByRole('button', { name: '결제 서비스 이전의 하위 업무 펼치기' }).click();
  await expect(page.getByRole('row').filter({ hasText: '데이터 옮기기' })).toBeVisible();
  await page.getByRole('link', { name: '결제 서비스 이전' }).click();

  // 취소는 사유를 받아야 한다.
  await page.getByRole('button', { name: '업무 취소' }).click();
  const dialog = page.getByRole('dialog', { name: '이 업무를 취소할까요?' });
  await dialog.getByRole('button', { name: '업무 취소' }).click();
  await expect(dialog.getByRole('alert')).toContainText('사유를 입력해 주세요');
  await dialog.getByLabel('사유').fill('이전 계획이 미뤄짐');
  await dialog.getByRole('button', { name: '업무 취소' }).click();
  await expect(page.getByRole('note')).toContainText('사유: 이전 계획이 미뤄짐');
  // 취소한 업무는 읽기만 한다. 고치는 단추가 없다.
  await expect(page.getByRole('button', { name: '고치기' })).toHaveCount(0);

  // 취소한 업무는 칸반에서 빠진다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  await expect(page.getByRole('link', { name: '결제 서비스 이전' })).toHaveCount(0);
  await page.goBack();
  await page.getByRole('button', { name: '다시 열기' }).click();
  await page.getByRole('dialog').getByLabel('사유').fill('일정이 다시 잡힘');
  await page.getByRole('dialog').getByRole('button', { name: '다시 열기' }).click();
  await expect(page.getByRole('button', { name: '고치기' })).toBeVisible();
  await page.getByRole('link', { name: '업무 목록' }).click();
  await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 서비스 이전' })).toBeVisible();
  // 하위 업무가 남아 완료가 거절된 요청(400)만 콘솔에 남는다.
  expect(errors.filter((text) => !text.includes('400'))).toEqual([]);
});

test('로그아웃하면 로그인 서버의 세션도 끝나 다시 계정을 묻는다', async ({ page }) => {
  await signIn(page, 'erin');
  // 로그아웃은 설정에 있다.
  await page.getByRole('link', { name: '내 설정' }).click();
  await page.getByRole('button', { name: '로그아웃' }).click();

  // 로그인 서버가 로그아웃을 확인받은 뒤 Mandu 첫 화면으로 돌려보낸다.
  await page.locator('#kc-logout').click();
  await expect(page.getByRole('link', { name: '조직 계정으로 로그인' })).toBeVisible();

  await page.getByRole('link', { name: '조직 계정으로 로그인' }).click();
  await expect(page.locator('#username')).toBeVisible();
});

test('없는 주소에서는 목록으로 돌아갈 길을 보여 준다', async ({ page }) => {
  await signIn(page, 'carol');
  await page.goto('/nowhere/at/all');
  await expect(page.getByText('찾을 수 없는 주소입니다')).toBeVisible();
  await page.getByRole('link', { name: '프로젝트 목록으로' }).click();
  await expect(page.getByRole('heading', { name: '프로젝트', level: 1 })).toBeVisible();
});

test('선행 업무를 연결하면 끝나기 전에는 시작할 수 없고, 연결을 지우면 시작할 수 있다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('선행 업무 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  for (const title of ['설계하기', '구현하기']) {
    await page.getByLabel('새 업무 제목').fill(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: title })).toBeVisible();
  }
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '구현하기' }).click();

  await page.getByRole('tab', { name: /선행과 후속 업무/ }).click();
  const links = page.getByRole('region', { name: '선행과 후속 업무' });
  await expect(links).toContainText('선행 업무가 없습니다');
  await links.getByLabel('선행 업무 고르기').selectOption({ label: '설계하기' });
  await links.getByRole('button', { name: '선행 업무 연결' }).click();
  await expect(links.getByRole('link', { name: /설계하기/ })).toBeVisible();
  await expect(links).toContainText('선행 업무 1건 대기');
  // 끝나지 않은 선행 업무가 있으면 시작 버튼이 없다.
  await expect(page.getByRole('group', { name: '상태' })).toHaveCount(0);

  // 칸반 카드에도 기다리는 중이라고 나오고, 선행 업무 쪽에서는 후속 업무로 보인다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  await expect(page.getByRole('article').filter({ hasText: '구현하기' })).toContainText('선행 업무 1건 대기');
  // 카드는 제목, 단계 줄, 정보 한 줄로 이루어지고 정보 줄의 순서가 늘 같다. 제목이 길어도 두 줄을 넘지 않는다.
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('제목이 아주 길어서 두 줄을 넘어가는 업무는 카드에서 두 줄까지만 보이고 나머지는 줄임표로 잘려야 한다는 것을 확인하는 업무');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toHaveCount(3);
  const cards = await page.getByRole('article').evaluateAll((list) =>
    list.map((card) => {
      const title = card.querySelector('[data-testid="card-title"]')!;
      const info = card.querySelector('[data-testid="card-info"]')!;
      const steps = card.querySelector('[data-testid="track"]');
      return {
        // 제목, 단계 줄, 정보 줄이 놓인 높이. 단계 줄이 없으면 -1.
        tops: [title.getBoundingClientRect().top, steps === null ? -1 : steps.getBoundingClientRect().top, info.getBoundingClientRect().top],
        titleHeight: title.getBoundingClientRect().height,
        // 정보 줄 안의 순서: 기간이 맨 앞, 담당자가 맨 뒤.
        info: [...info.children].map((child) => child.getAttribute('data-testid')),
        clipped: info.scrollWidth > info.clientWidth + 1,
      };
    }),
  );
  // 제목이 짧은 카드의 제목 높이가 한 줄의 높이다.
  const oneLine = Math.min(...cards.map((card) => card.titleHeight));
  for (const card of cards) {
    expect(card.tops[1], JSON.stringify(card)).toBeGreaterThan(card.tops[0]!);
    expect(card.tops[2], JSON.stringify(card)).toBeGreaterThan(card.tops[1]!);
    expect(Math.round(card.titleHeight / oneLine)).toBeLessThanOrEqual(2);
    expect([card.info[0], card.info.at(-1)]).toEqual(['card-period', 'card-owner']);
    expect(card.clipped).toBe(false);
  }
  // 긴 제목은 두 줄로 줄여 보인다.
  expect(Math.max(...cards.map((card) => Math.round(card.titleHeight / oneLine)))).toBe(2);
  // 우선순위는 제목 앞의 작은 색 원으로 보이고, 칸반 위에 그 뜻이 적혀 있다. 보통인 카드에는 원이 없다.
  await expect(page.getByText('제목 앞 원의 색은 우선순위')).toBeVisible();
  await expect(page.getByRole('article').getByRole('img', { name: /^우선순위/ })).toHaveCount(0);
  // 기다리는 선행 업무는 그림과 숫자로, 정해진 날짜가 없으면 "기간 없음"으로 보인다.
  await expect(page.getByRole('article').filter({ hasText: '구현하기' }).getByTestId('card-period')).toHaveText('기간 없음');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '설계하기' }).click();
  await page.getByRole('tab', { name: /선행과 후속 업무/ }).click();
  await expect(page.getByRole('region', { name: '선행과 후속 업무' }).getByRole('link', { name: /구현하기/ })).toBeVisible();
  await page.getByRole('region', { name: '선행과 후속 업무' }).getByRole('link', { name: /구현하기/ }).click();

  // 연결을 지우면 바로 시작할 수 있다.
  await page.getByRole('tab', { name: /선행과 후속 업무/ }).click();
  await page.getByRole('region', { name: '선행과 후속 업무' }).getByRole('button', { name: '설계하기 연결 지우기' }).click();
  await expect(page.getByRole('status')).toContainText('설계하기 연결을 지웠습니다');
  await expect(page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('팀원이 남의 업무에 수정을 요청하면 책임자가 승인해 반영하고, 팀장은 보류하고 삭제한다', async ({ browser }) => {
  const alice = await userPage(browser, 'alice');
  const bob = await userPage(browser, 'bob');
  await allowCreating(alice.page);
  const name = unique('수정 요청 시험');
  await createProject(alice.page, name);
  await openMembers(alice.page);
  await alice.page.getByLabel('계정 코드').fill(await accountCode(bob.page));
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('밥 시험');
  await bob.page.reload();
  await bob.page.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: '수락' }).click();
  await expectProject(bob.page, name);

  await alice.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await alice.page.getByRole('button', { name: '업무 등록' }).click();
  await alice.page.getByLabel('새 업무 제목').fill('결제 화면 고치기');
  await alice.page.keyboard.press('Enter');
  await expect(alice.page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 화면 고치기' })).toBeVisible();

  // 팀원은 남의 업무를 바로 고치지 못하고, 같은 입력란에 바꿀 내용을 적어 요청한다.
  await bob.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await bob.page.reload();
  await bob.page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 화면 고치기' }).click();
  await expect(bob.page.getByRole('note').filter({ hasText: '바로 고칠 수 없습니다' })).toBeVisible();
  await expect(bob.page.getByRole('button', { name: '저장' })).toHaveCount(0);
  await bob.page.getByRole('button', { name: '수정 요청하기' }).click();
  await bob.page.getByLabel('제목', { exact: true }).fill('결제 화면의 오류 문구 고치기');
  await bob.page.getByLabel('요청하는 이유').fill('범위를 분명히 하면 좋겠습니다');
  await bob.page.getByRole('button', { name: '수정 요청 보내기' }).click();
  await expect(bob.page.getByRole('status')).toContainText('수정을 요청했습니다');
  const sent = bob.page.getByRole('region', { name: '수정 요청' });
  await expect(sent).toContainText('승인 대기');
  // 요청만으로는 제목이 바뀌지 않는다.
  await expect(bob.page.getByRole('heading', { level: 1, name: '결제 화면 고치기' })).toBeVisible();

  // 책임자(만든 사람) 쪽: 카드에 요청이 있다고 나오고, 상세에서 지금 값과 제안을 나란히 보고 승인한다.
  await alice.page.reload();
  await expect(alice.page.getByRole('article').filter({ hasText: '결제 화면 고치기' })).toContainText('수정 요청 1건');
  await alice.page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 화면 고치기' }).click();
  const requests = alice.page.getByRole('region', { name: '수정 요청' });
  await expect(requests).toContainText('범위를 분명히 하면 좋겠습니다');
  await expect(requests).toContainText('결제 화면의 오류 문구 고치기');
  await requests.getByRole('button', { name: '승인하고 반영' }).click();
  await expect(alice.page.getByRole('status')).toContainText('요청을 승인해 업무에 반영했습니다');
  await expect(alice.page.getByRole('heading', { level: 1, name: '결제 화면의 오류 문구 고치기' })).toBeVisible();
  await expect(requests).toContainText('반영됨');
  // 이력에 승인한 사람과 요청한 사람이 함께 남는다.
  await alice.page.getByRole('tab', { name: /수정 이력/ }).click();
  const history = alice.page.getByRole('region', { name: '수정 이력' });
  await expect(history.getByRole('listitem').first()).toContainText('버전 2');
  await expect(history.getByRole('listitem').first()).toContainText('밥 시험 님의 요청을 승인');

  // 보류는 사유를 받고, 보류 중에는 시작 버튼이 없다. 팀원에게는 보류와 삭제 버튼이 없다.
  await expect(bob.page.getByRole('button', { name: '보류' })).toHaveCount(0);
  await expect(bob.page.getByRole('button', { name: '업무 삭제' })).toHaveCount(0);
  await alice.page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await alice.page.getByRole('button', { name: '저장' }).click();
  await expect(alice.page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' })).toBeVisible();
  await alice.page.getByRole('button', { name: '보류', exact: true }).click();
  const dialog = alice.page.getByRole('dialog', { name: '이 업무를 보류할까요?' });
  await dialog.getByLabel('사유').fill('디자인 확정을 기다림');
  await dialog.getByRole('button', { name: '보류' }).click();
  await expect(alice.page.getByRole('note').filter({ hasText: '사유: 디자인 확정을 기다림' })).toBeVisible();
  await expect(alice.page.getByRole('group', { name: '상태' })).toHaveCount(0);
  await alice.page.getByRole('link', { name: '업무 목록' }).click();
  await expect(alice.page.getByRole('article').filter({ hasText: '결제 화면의 오류 문구 고치기' })).toContainText('보류 중');
  await alice.page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 화면의 오류 문구 고치기' }).click();
  await alice.page.getByRole('button', { name: '보류 풀기' }).click();
  await expect(alice.page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' })).toBeVisible();

  // 삭제는 한 번 더 묻고, 지운 뒤에는 목록에서 사라진다.
  await alice.page.getByRole('button', { name: '업무 삭제' }).click();
  await alice.page.getByRole('dialog', { name: '이 업무를 삭제할까요?' }).getByRole('button', { name: '업무 삭제' }).click();
  await expect(alice.page.getByRole('status').filter({ hasText: '결제 화면의 오류 문구 고치기 업무를 삭제했습니다' })).toBeVisible();
  await expect(alice.page.getByRole('button', { name: '업무 등록' })).toBeVisible();
  await expect(alice.page.getByRole('link', { name: '결제 화면의 오류 문구 고치기' })).toHaveCount(0);
  expect(alice.errors).toEqual([]);
  expect(bob.errors).toEqual([]);
});

test('확인 창과 사유 창을 Esc나 취소로 닫으면 창을 연 단추로 포커스가 돌아가고, 오류 문구는 입력의 설명으로 읽힌다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('창 포커스 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('창을 여는 업무');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '창을 여는 업무' }).click();

  // 확인 창: 본문이 창의 설명으로 읽히고, Esc로 닫아도 취소로 닫아도 연 단추로 돌아간다.
  const remove = page.getByRole('button', { name: '업무 삭제' });
  await remove.click();
  const confirm = page.getByRole('dialog', { name: '이 업무를 삭제할까요?' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveAccessibleDescription(/삭제한 업무는 목록에서 사라지고/);
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(remove).toBeFocused();
  await remove.click();
  await confirm.getByRole('button', { name: '취소' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(remove).toBeFocused();
  // 창은 화면 가장자리와 여백을 둔다.
  await page.setViewportSize({ width: 390, height: 844 });
  // 좁은 화면에서는 삭제 단추가 … 단추로 여는 창 안에 있다. 누르면 그 창이 닫히고 확인 창이 뜬다.
  await page.getByRole('button', { name: '세부 정보와 다른 동작' }).click();
  await remove.click();
  await expect(page.getByRole('dialog', { name: '세부 정보' })).toBeHidden();
  const narrow = (await confirm.boundingBox())!;
  expect(narrow.x).toBeGreaterThanOrEqual(16);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(390 - 16);
  await confirm.getByRole('button', { name: '취소' }).click();
  await page.setViewportSize({ width: 1280, height: 720 });

  // 사유 창: 사유 없이 보내면 오류가 입력의 설명으로 이어지고, 취소로 닫으면 연 단추로 돌아간다.
  const cancel = page.getByRole('button', { name: '업무 취소' });
  await cancel.click();
  const reason = page.getByRole('dialog', { name: '이 업무를 취소할까요?' });
  await reason.getByRole('button', { name: '업무 취소' }).click();
  await expect(reason.getByRole('alert')).toContainText('사유를 입력해 주세요');
  await expect(reason.getByLabel('사유')).toHaveAccessibleDescription('사유를 입력해 주세요');
  await reason.getByRole('button', { name: '취소', exact: true }).click();
  await expect(reason).toHaveCount(0);
  await expect(cancel).toBeFocused();

  // 줄을 바꿔 적은 사유는 알림 줄에서도 줄이 나뉘어 보인다.
  await cancel.click();
  await reason.getByLabel('사유').fill('첫째 줄\n둘째 줄');
  await reason.getByRole('button', { name: '업무 취소' }).click();
  const note = page.getByRole('note').filter({ hasText: '첫째 줄' });
  await expect(note).toBeVisible();
  await expect(note.locator('p')).toHaveCSS('white-space', 'pre-line');
  expect(errors).toEqual([]);
});

test('390px 손가락 기기에서 수정 요청하기를 누르면 보내기 단추가 보이고, 요청이 올라가며, 열린 수정 요청 탭이 화면 안에 있다', async ({ browser }) => {
  const alice = await userPage(browser, 'alice');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'ko-KR' });
  const bob = await context.newPage();
  const errors = watchErrors(bob);
  await signIn(bob, 'bob');
  await allowCreating(alice.page);
  const name = unique('모바일 요청 시험');
  await createProject(alice.page, name);
  await openMembers(alice.page);
  await alice.page.getByLabel('계정 코드').fill(await accountCode(bob));
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('밥 시험');
  await bob.reload();
  await bob.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: '수락' }).tap();
  await expectProject(bob, name);
  // 좁은 화면에서 글을 감춘 위쪽 줄의 링크도 이름으로 찾는다.
  await expect(bob.getByRole('link', { name: '내 결정함' })).toBeVisible();

  await alice.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await alice.page.getByRole('button', { name: '업무 등록' }).click();
  await alice.page.getByLabel('새 업무 제목').fill('모바일에서 고칠 업무');
  await alice.page.keyboard.press('Enter');
  await expect(alice.page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '모바일에서 고칠 업무' })).toBeVisible();

  await bob.reload();
  // 좁은 화면의 칸반은 고른 상태의 카드만 보인다. 진행 중에 업무가 없으면 할 일이 먼저 보인다.
  await expect(bob.getByRole('tab', { name: '할 일, 1건' })).toHaveAttribute('aria-selected', 'true');
  await bob.getByRole('tabpanel').getByRole('link', { name: '모바일에서 고칠 업무' }).tap();
  await bob.getByRole('button', { name: '수정 요청하기' }).tap();
  // 세부 정보는 창 안에 있어도, 이유를 적는 칸과 보내기 단추가 내용 아래에 보인다.
  const send = bob.getByRole('button', { name: '수정 요청 보내기' });
  await expect(send).toBeVisible();
  await bob.getByLabel('제목', { exact: true }).fill('모바일에서 고친 제목');
  await bob.getByLabel('요청하는 이유').fill('모바일에서 보냅니다');
  await send.tap();
  await expect(bob.getByRole('status')).toContainText('수정을 요청했습니다');
  await expect(bob.getByRole('region', { name: '수정 요청' })).toContainText('승인 대기');
  // 보낸 뒤 열린 요청과 이력 탭(수정 요청을 담은 탭)은 화면 안에 있다.
  await expect(bob.getByRole('tab', { name: /요청과 이력/ })).toHaveAttribute('aria-selected', 'true');
  await expect(bob.getByRole('tab', { name: /요청과 이력/ })).toBeInViewport({ ratio: 0.95 });

  // 책임자 쪽: 처리할 요청이 있어 처음부터 열리는 요청과 이력 탭도 모바일 폭에서 화면 안에 있다.
  await alice.page.setViewportSize({ width: 390, height: 844 });
  await alice.page.reload();
  await alice.page.getByRole('tabpanel').getByRole('link', { name: '모바일에서 고칠 업무' }).click();
  const tab = alice.page.getByRole('tab', { name: /요청과 이력/ });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  // 탭 줄의 아래 선과 겹치는 1px을 빼고 모두 보인다.
  await expect(tab).toBeInViewport({ ratio: 0.95 });
  await expect(alice.page.getByRole('region', { name: '수정 요청' })).toContainText('모바일에서 고친 제목');
  expect(errors).toEqual([]);
  expect(alice.errors).toEqual([]);
  await context.close();
});

test('브라우저 탭에 파비콘이 뜨고, 로고를 누르면 첫 화면으로 간다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  // 파비콘 세 가지가 문서에 연결되어 있고 실제로 내려온다.
  for (const [selector, type] of [
    ['link[rel="icon"][href="/favicon.svg"]', 'image/svg+xml'],
    ['link[rel="icon"][href="/favicon.ico"]', 'image/'],
    ['link[rel="apple-touch-icon"]', 'image/png'],
  ] as const) {
    const href = await page.locator(selector).getAttribute('href');
    const response = await page.request.get(href!);
    expect(response.status(), href!).toBe(200);
    expect(response.headers()['content-type'], href!).toContain(type);
  }
  // 다른 화면에서 로고를 누르면 첫 화면(프로젝트 목록)으로 돌아간다.
  await page.goto('/settings');
  await page.getByRole('link', { name: '모든 프로젝트로 이동' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(errors).toEqual([]);
});

test('API 문서 화면이 열리고 묶음별로 API가 보인다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await page.goto('/api/docs');
  await expect(page.getByRole('heading', { name: /Mandu API/ })).toBeVisible();
  for (const tag of ['로그인', '프로젝트', '초대', '업무']) {
    await expect(page.locator('.opblock-tag').filter({ hasText: tag }).first()).toBeVisible();
  }
  // 하나를 펼치면 받는 값과 응답 형식이 나온다.
  await page.locator('.opblock-summary').filter({ hasText: '/api/v1/projects/{project}/tasks' }).first().click();
  await expect(page.getByText('Responses').first()).toBeVisible();
  // 보안 정책에 막힌 것이 없어야 한다(막히면 콘솔 오류로 남는다).
  expect(errors).toEqual([]);
});

test('끝난 지 오래된 업무는 접어 두고, 상태를 골라 볼 수 있으며, 열은 화면 높이 안에서 스크롤한다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('긴 목록 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  for (const title of ['오래전에 끝낸 업무', '어제 끝낸 업무', '아직 할 일']) {
    await page.getByLabel('새 업무 제목').fill(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: title })).toBeVisible();
  }
  // 끝난 날짜가 다른 업무를 만들기 위해, 목록 응답에서 두 건을 끝난 것으로 바꿔 보여 준다.
  await page.route('**/api/v1/projects/*/tasks*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { tasks: Array<{ title: string; status: string; closedAt: string | null; stepPosition: number | null }> };
    for (const task of body.tasks) {
      if (task.title === '오래전에 끝낸 업무') Object.assign(task, { status: 'done', closedAt: '2026-01-05T03:00:00Z', stepPosition: null });
      if (task.title === '어제 끝낸 업무') Object.assign(task, { status: 'done', closedAt: new Date().toISOString(), stepPosition: null });
    }
    await route.fulfill({ response, json: body });
  });
  await page.reload();

  // 완료 열: 개수는 전체(2)이고 카드는 최근 것만 보인다. 눌러서 펼치고 다시 접는다.
  const done = page.getByRole('region', { name: '완료' });
  await expect(done.getByTestId('column-count')).toHaveText('2');
  await expect(done.getByRole('article')).toHaveCount(1);
  await expect(done.getByRole('link', { name: '어제 끝낸 업무' })).toBeVisible();
  await done.getByRole('button', { name: '이전 완료 1건 보기' }).click();
  await expect(done.getByRole('article')).toHaveCount(2);
  await done.getByRole('button', { name: '최근 7일 완료만 보기' }).click();
  await expect(done.getByRole('article')).toHaveCount(1);
  // 제목으로 찾을 때는 접어 둔 업무도 나온다.
  await page.getByLabel('업무 검색').fill('오래전');
  await expect(done.getByRole('link', { name: '오래전에 끝낸 업무' })).toBeVisible();
  await page.getByLabel('업무 검색').fill('');
  await expect(done.getByRole('article')).toHaveCount(1);

  // 목록 보기에도 같은 규칙이 적용된다.
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).click();
  await expect(page.getByRole('row').filter({ hasText: '어제 끝낸 업무' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '오래전에 끝낸 업무' })).toHaveCount(0);
  await page.getByRole('button', { name: '이전 완료 1건 보기' }).click();
  await expect(page.getByRole('row').filter({ hasText: '오래전에 끝낸 업무' })).toBeVisible();
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '칸반' }).click();

  // 상태를 고르면 그 상태의 열만 남고, 주소에 남아 새로 고쳐도 유지된다. 여러 개를 고를 수 있다.
  const status = page.getByRole('group', { name: '상태' });
  await status.getByRole('button', { name: '할 일' }).click();
  await expect(page).toHaveURL(/status=todo/);
  await expect(page.getByRole('region', { name: '할 일' })).toBeVisible();
  await expect(page.getByRole('region', { name: '완료' })).toHaveCount(0);
  await status.getByRole('button', { name: '완료' }).click();
  await expect(page).toHaveURL(/status=todo%2Cdone/);
  await page.reload();
  await expect(page.getByRole('region', { name: '완료' })).toBeVisible();
  await expect(page.getByRole('region', { name: '진행 중' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: '상태' }).getByRole('button', { name: '완료' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '필터 지우기' }).click();
  await expect(page.getByRole('region', { name: '진행 중' })).toBeVisible();

  // 열은 화면 높이를 넘지 않고, 넘치는 카드는 그 열 안에서 스크롤한다.
  const bottom = await page.getByRole('region', { name: '할 일' }).evaluate((node) => Math.round(node.getBoundingClientRect().bottom));
  expect(bottom).toBeLessThanOrEqual(page.viewportSize()!.height);
  await expect(page.getByRole('region', { name: '할 일' }).getByTestId('column-cards')).toHaveCSS('overflow-y', 'auto');
  // 좁은 화면에서는 고른 상태의 카드만 쌓고, 그 안에서 스크롤하지 않고 화면 전체를 민다.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('tabpanel').and(page.getByTestId('column-cards'))).toHaveCSS('overflow-y', 'visible');
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(errors).toEqual([]);
});

test('작업 결과에 화면 그림을 붙이고, 눌러서 크게 보고, 뗀다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('그림 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('로그인 화면 고치기');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '로그인 화면 고치기' }).click();
  await page.getByRole('tab', { name: '작업 결과' }).click();

  const shots = page.getByRole('region', { name: '화면 그림' });
  await expect(shots).toContainText('붙인 그림이 없습니다');
  // 화면을 그대로 찍어 그림 두 장을 붙인다.
  const before = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 360 } });
  const after = await page.screenshot({ clip: { x: 0, y: 0, width: 800, height: 500 } });
  await shots.getByLabel('그림 붙이기').setInputFiles([
    { name: '이전 화면.png', mimeType: 'image/png', buffer: before },
    { name: '지금 화면.png', mimeType: 'image/png', buffer: after },
  ]);
  await expect(page.getByRole('status').filter({ hasText: '그림 2장을 붙였습니다' })).toBeVisible();
  await expect(shots.getByRole('listitem')).toHaveCount(2);
  await expect(shots.getByRole('listitem').first()).toContainText('이전 화면.png');
  // 그림이 실제로 내려와 그려진다.
  await expect.poll(() => shots.getByTestId('shot-thumb').first().evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBe(640);

  // 누르면 크게 보이고 Esc로 닫는다.
  await shots.getByRole('button', { name: '지금 화면.png 크게 보기' }).click();
  const view = page.getByRole('dialog', { name: '지금 화면.png' });
  await expect(view.getByRole('img', { name: '지금 화면.png' })).toBeVisible();
  // 800px짜리 그림이 줄어들지 않고 제 크기로 보인다.
  await expect.poll(() => view.getByRole('img', { name: '지금 화면.png' }).evaluate((img) => Math.round(img.getBoundingClientRect().width))).toBe(800);
  await expect(view.getByRole('link', { name: '새 창에서 원본 보기' })).toHaveAttribute('href', /\/api\/v1\/files\//);
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  // 닫으면 그 그림을 연 단추로 포커스가 돌아간다.
  await expect(shots.getByRole('button', { name: '지금 화면.png 크게 보기' })).toBeFocused();

  // 그림이 아닌 파일은 올리기 전에 이유를 알려 주고 받지 않는다.
  await shots.getByLabel('그림 붙이기').setInputFiles([{ name: '메모.txt', mimeType: 'text/plain', buffer: Buffer.from('글') }]);
  await expect(page.getByRole('status').filter({ hasText: 'PNG, JPEG, WebP 그림만 붙일 수 있습니다' })).toBeVisible();
  await expect(shots.getByRole('listitem')).toHaveCount(2);

  // 뗀 그림은 사라지고, 붙이고 뗀 것이 수정 이력에 남는다.
  await shots.getByRole('button', { name: '이전 화면.png 떼기' }).click();
  await expect(shots.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('tab', { name: /수정 이력/ }).click();
  await expect(page.getByRole('region', { name: '수정 이력' })).toContainText('화면 그림');
  expect(errors).toEqual([]);
});

test('디자인 가이드의 견본 화면은 밝은 값과 어두운 값을 함께 보여 주고 모바일 폭에서 가로로 밀리지 않는다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/guide');
  await expect(page.getByRole('heading', { name: '디자인 가이드 견본', level: 1 })).toBeVisible();

  // 같은 이름의 색이 밝은 구역과 어두운 구역에서 다른 값으로 그려진다.
  await expect(page.getByTestId('guide-light').first()).toHaveCSS('background-color', 'rgb(246, 247, 249)');
  await expect(page.getByTestId('guide-dark').first()).toHaveCSS('background-color', 'rgb(21, 21, 24)');

  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(errors).toEqual([]);
});

test('견본 화면의 요소는 키보드로 쓸 수 있다: 탭은 화살표로 옮기고, 필터는 켜지고, 대화상자는 Esc로 닫힌다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await page.goto('/guide');
  const light = (name: string) => page.locator(`[data-specimen="${name}"] [data-theme="light"]`);

  // 탭: 고른 탭에서 오른쪽 화살표를 누르면 다음 탭이 골라지고 포커스도 옮겨 간다.
  const tabs = light('Tabs').getByRole('tab');
  await tabs.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toBeFocused();

  // 필터: 누르면 켜지고 다시 누르면 꺼진다. 하나 고르는 필터는 고른 이름을 보여 준다.
  const todo = light('Filter').getByRole('button', { name: '할 일' });
  await expect(todo).toHaveAttribute('aria-pressed', 'false');
  await todo.click();
  await expect(todo).toHaveAttribute('aria-pressed', 'true');
  await light('Filter').getByLabel('담당자').selectOption('me');
  await expect(light('Filter').locator('span', { hasText: /^나$/ })).toBeVisible();

  // 메뉴: 여는 단추가 열림 상태를 알리고, 고른 줄에 표시가 붙는다.
  const more = light('Menu').getByRole('button', { name: '더 보기' });
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await light('Menu').getByRole('menuitemradio', { name: '긴급' }).click();
  await expect(light('Menu').getByRole('menuitemradio', { name: '긴급' })).toHaveAttribute('aria-checked', 'true');
  // 메뉴: 위아래 화살표로 옮기고 끝에서 처음으로 돈다. Home과 End는 처음과 끝으로 가고, Esc로 닫으면 여는 단추로 포커스가 돌아간다.
  await expect(light('Menu').getByRole('menuitemradio', { name: '긴급' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(light('Menu').getByRole('menuitemradio', { name: '높음' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(light('Menu').getByRole('menuitem', { name: '삭제' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(light('Menu').getByRole('menuitemradio', { name: '긴급' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(light('Menu').getByRole('menuitem', { name: '삭제' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(light('Menu').getByRole('menuitemradio', { name: '긴급' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(light('Menu').getByRole('menu')).toHaveCount(0);
  await expect(more).toBeFocused();

  // 대화상자: 열리면 제목으로 찾을 수 있고 Esc로 닫힌다.
  await light('Dialog').getByRole('button', { name: '창 열기' }).click();
  const dialog = page.getByRole('dialog', { name: '업무를 삭제할까요?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription(/삭제하면 되돌릴 수 없습니다/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(light('Dialog').getByRole('button', { name: '창 열기' })).toBeFocused();

  // 잠깐 뜨는 알림은 화면 읽기 프로그램에 상태로 알린다.
  await light('Toast').getByRole('button', { name: '알림 띄우기' }).click();
  await expect(page.getByRole('status').filter({ hasText: '업무를 리뷰로 넘겼습니다' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('손가락으로 누르는 기기에서 견본 화면의 누르는 요소는 높이 44px 안 어디를 눌러도 눌린다', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'ko-KR' });
  const page = await context.newPage();
  await signIn(page, 'alice');
  await page.goto('/guide');
  await expect(page.getByRole('heading', { name: '요소', level: 2 })).toBeVisible();
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);

  // 요소의 가운데에서 위아래로 21px 떨어진 곳에 그 요소(또는 그 요소를 감싼 누르는 영역)가 있어야 한다.
  // 글 안의 링크(링크와 읽는 글의 견본)는 줄 높이를 따르므로 뺀다. 닫힌 대화상자 안의 단추나 포커스를 받아야 나타나는 건너뛰기 링크처럼 보이지 않는 것도 뺀다.
  const result = (await page.evaluate(`(() => {
    const small = [];
    const all = document.querySelectorAll('[data-specimen]:not([data-specimen=TextLink], [data-specimen=Prose]) :is(button, select, textarea, input:not([type=checkbox]), label:has(input[type=checkbox]), a[href])');
    let measured = 0;
    for (const el of all) {
      if (el.matches(':disabled')) continue;
      el.scrollIntoView({ block: 'center' });
      const box = el.getBoundingClientRect();
      if (box.height <= 1 || box.width <= 1) continue;
      measured += 1;
      const x = box.left + Math.min(box.width / 2, 20);
      const y = box.top + box.height / 2;
      const hit = (dy) => {
        const at = document.elementFromPoint(x, y + dy);
        return at !== null && (el.contains(at) || (at.contains(el) && at.closest('[data-specimen]') !== at && getComputedStyle(at).cursor === 'pointer'));
      };
      if (!(hit(-21) && hit(21))) small.push(el.closest('[data-specimen]').dataset.specimen + ' ' + el.tagName + ' ' + Math.round(box.height));
    }
    return { measured, small };
  })()`)) as { measured: number; small: string[] };
  expect(result.small).toEqual([]);
  expect(result.measured).toBeGreaterThan(60);
  await context.close();
});

/* 요소의 모양을 값으로 적어 둔 기준과 비교한다. 그림은 기기마다 조금씩 달라서, 그림 대신 브라우저가 계산한 색, 글자, 여백, 모서리, 그림자를 비교한다.
   요소의 모양을 일부러 바꿨으면 npm run acceptance -w @mandu/acceptance -- --update-snapshots 로 기준을 다시 만들고, 바뀐 줄을 PR에서 확인한다. */
for (const device of ['desktop', 'touch'] as const) {
  test(`견본 화면의 요소 모양이 기준과 같다 (${device})`, async ({ browser }) => {
    const context = await browser.newContext(
      device === 'touch' ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'ko-KR' } : { viewport: { width: 1280, height: 900 }, locale: 'ko-KR' },
    );
    const page = await context.newPage();
    await signIn(page, 'alice');
    await page.goto('/guide');
    await expect(page.getByRole('heading', { name: '요소', level: 2 })).toBeVisible();
    await page.evaluate('document.fonts.ready');
    const styles = (await page.evaluate(`(() => {
      const KEYS = ['color', 'backgroundColor', 'boxShadow', 'borderRadius', 'borderTopWidth', 'borderBottomWidth', 'borderTopColor', 'borderBottomColor', 'fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'height', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'opacity', 'textDecorationLine'];
      const lines = [];
      for (const specimen of document.querySelectorAll('[data-specimen]')) {
        for (const panel of specimen.querySelectorAll('[data-theme]')) {
          let index = 0;
          for (const el of panel.querySelectorAll('*')) {
            if (el.closest('svg') !== null && el.tagName !== 'svg') continue;
            const box = el.getBoundingClientRect();
            if (box.width === 0) continue;
            const computed = getComputedStyle(el);
            const text = [...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent.trim()).join(' ').slice(0, 12);
            const values = KEYS.map((key) => {
              const value = computed[key];
              return key + '=' + (key === 'height' ? Math.round(parseFloat(value)) : key === 'fontFamily' ? value.split(',')[0] : value);
            }).join('; ');
            lines.push(specimen.dataset.specimen + ' ' + panel.dataset.theme + ' ' + (index++) + ' <' + el.tagName.toLowerCase() + '> ' + JSON.stringify(text) + ' ' + values);
          }
        }
      }
      return lines.join('\\n') + '\\n';
    })()`)) as string;
    expect(styles).toMatchSnapshot(`guide-elements-${device}.txt`);
    await context.close();
  });
}

test('내 설정에서 화면 밝기를 고르면 바로 바뀌고, 다시 열어도 유지된다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await page.goto('/settings');
  const main = page.getByRole('main');
  // 고른 적이 없으면 기기의 설정(시험 브라우저는 밝은 화면)을 따른다.
  await expect(page.getByLabel('화면 밝기')).toHaveValue('system');
  await expect(main).toHaveCSS('background-color', 'rgb(246, 247, 249)');

  await page.getByLabel('화면 밝기').selectOption('dark');
  await expect(main).toHaveCSS('background-color', 'rgb(21, 21, 24)');
  await expect(page.getByRole('heading', { name: '내 설정', level: 1 })).toHaveCSS('color', 'rgb(242, 242, 244)');

  // 업무 화면도 같은 밝기로 열린다.
  await page.reload();
  await expect(page.getByLabel('화면 밝기')).toHaveValue('dark');
  await expect(main).toHaveCSS('background-color', 'rgb(21, 21, 24)');

  await page.getByLabel('화면 밝기').selectOption('light');
  await expect(main).toHaveCSS('background-color', 'rgb(246, 247, 249)');
  expect(errors).toEqual([]);
});

test('기기가 어두운 화면이면 고르지 않아도 어둡게 열린다', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'dark', locale: 'ko-KR' });
  const page = await context.newPage();
  await signIn(page, 'alice');
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(21, 21, 24)');
  await context.close();
});

/* 내 결정함. 위쪽 줄의 개수는 한 사람이 가진 것 전체이므로, 다른 시험과 함께 쓰는 계정 대신 이 시험만 쓰는 계정을 만들어 세션 쿠키로 들어간다. */

interface InboxPerson {
  user: SeededUser;
  api: APIRequestContext;
  /** api가 부르는 주소의 앞부분. 사람은 /api/v1(생략), AI 팀원은 토큰으로 쓰는 /worker/v1. */
  base?: string;
}

const baseOf = (who: InboxPerson) => who.base ?? '/api/v1';

async function inboxPerson(label: string): Promise<InboxPerson> {
  const user = await addSignedInUser(owner, label, apiServerEnv.MANDU_SESSION_SECRET!);
  return { user, api: await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } }) };
}

/** 그 계정으로 이미 로그인한 브라우저 화면. */
async function inboxPage(browser: Browser, who: InboxPerson, options: Parameters<Browser['newContext']>[0] = {}): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ locale: 'ko-KR', ...options });
  await context.addCookies([{ name: SESSION_COOKIE, value: who.user.sessionToken, url: apiUrl }]);
  const page = await context.newPage();
  return { context, page, errors: watchErrors(page) };
}

interface SeededTask {
  id: string;
  version: number;
  stepPosition: number | null;
  steps: Array<{ shape: string }>;
}

async function seedTask(who: InboxPerson, projectId: string, params: Record<string, unknown>): Promise<SeededTask> {
  const response = await write(who.api, `${baseOf(who)}/projects/${projectId}/tasks`, { result: '바뀐 화면: 로그인. 만료된 세션으로 들어가 다시 로그인하는지 확인함', ...params });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as SeededTask;
}

/** 업무를 시작해 첫 판단 단계(리뷰)까지 넘긴다. */
async function seedReview(who: InboxPerson, task: SeededTask): Promise<void> {
  let current = task;
  for (const params of [{ status: 'active' }, ...Array.from({ length: 10 }, () => ({ step: 'next' }))]) {
    if (current.stepPosition !== null && current.steps[current.stepPosition - 1]!.shape === 'gate') return;
    const response = await who.api.patch(`${baseOf(who)}/tasks/${current.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: current.version }, params } });
    expect(response.status(), await response.text()).toBe(200);
    current = (await response.json()).task as SeededTask;
  }
  throw new Error('판단 단계에 닿지 못함');
}

async function seedRequest(who: InboxPerson, task: SeededTask, changes: Record<string, unknown>): Promise<void> {
  const response = await write(who.api, `${baseOf(who)}/tasks/${task.id}/change-requests`, { changes, note: '일정에 맞춰 바꾸면 좋겠습니다' });
  expect(response.status(), await response.text()).toBe(201);
}

test('390px 손가락 기기에서 내 결정함의 줄을 눌러 리뷰를 통과시키고 수정 요청을 승인하면 위쪽 줄의 개수가 줄어든다', async ({ browser }) => {
  const [lead, carol, dave] = await Promise.all([inboxPerson('팀장'), inboxPerson('캐럴'), inboxPerson('데이브')]);
  const project = await addProject(owner, unique('결정함 화면'), lead.user.id, { [carol.user.id]: 'member', [dave.user.id]: 'member' });
  // 하위 업무의 리뷰 한 건과, 시작하지 않은 업무의 수정 요청 한 건. 칸반의 리뷰 열만 봐서는 둘 다 놓친다.
  const parent = await seedTask(lead, project.publicId, { title: '세션 만료 개편', ownerId: carol.user.publicId });
  await seedReview(carol, await seedTask(carol, project.publicId, { title: '만료 안내 문구 고치기', parentId: parent.id, ownerId: carol.user.publicId, reviewRequired: true }));
  await seedRequest(dave, parent, { title: '세션 만료와 재로그인 개편' });

  const phone = await inboxPage(browser, lead, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const { page } = phone;
  await page.goto('/');
  // 좁은 화면에서도 그림 옆에 개수가 보이고, 화면 읽기 프로그램은 이름과 개수를 함께 읽는다.
  const inbox = page.getByRole('navigation', { name: '내 알림과 계정' }).getByRole('link', { name: /^내 결정함/ });
  await expect(inbox).toHaveAccessibleName('내 결정함, 2건');
  await expect(inbox.getByText('2', { exact: true })).toBeVisible();
  await inbox.tap();
  await expect(page.getByRole('heading', { name: '내 결정함', level: 1 })).toBeVisible();

  const reviews = page.getByRole('region', { name: '리뷰를 기다리는 업무' });
  const requests = page.getByRole('region', { name: '승인을 기다리는 수정 요청' });
  const reviewRow = reviews.getByRole('link', { name: /만료 안내 문구 고치기/ });
  // 줄에는 업무 제목, 프로젝트와 상위 업무, 누가 넘겼는지, 어느 판단 단계인지가 보인다.
  await expect(reviewRow).toContainText(`${project.name}, 세션 만료 개편의 하위 업무`);
  await expect(reviewRow).toContainText(`${carol.user.displayName} 님이`);
  await expect(reviewRow).toContainText('코드 리뷰');
  await expect(requests.getByRole('link', { name: /세션 만료 개편/ })).toContainText(`${dave.user.displayName} 님이`);
  await expect(page.getByRole('region', { name: '답을 기다리는 내 요청' })).toHaveCount(0);
  // 가로로 밀리지 않고, 누르는 줄의 높이는 44px 이상이다.
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(await page.evaluate("document.querySelector('main').scrollWidth")).toBeLessThanOrEqual(390);
  for (const row of await page.getByRole('main').getByRole('listitem').getByRole('link').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // 결정함에 나온 업무를 열면 통과 단추가 실제로 있다. 통과시키면 개수가 줄어든다.
  await reviewRow.tap();
  await expect(page.getByRole('heading', { name: '만료 안내 문구 고치기', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '통과: 문서화' }).tap();
  await expect(page.getByRole('status')).toContainText('만료 안내 문구 고치기');
  await expect(inbox).toHaveAccessibleName('내 결정함, 1건');

  // 수정 요청의 줄을 누르면 수정 요청 탭이 열린 채로 업무가 열리고 승인 단추가 있다.
  await inbox.tap();
  await expect(requests.getByRole('link')).toHaveCount(1);
  await expect(reviews).toHaveCount(0);
  await requests.getByRole('link', { name: /세션 만료 개편/ }).tap();
  // 좁은 화면에서는 수정 요청이 요청과 이력 탭에 있다.
  await expect(page.getByRole('tab', { name: /요청과 이력/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '승인하고 반영' }).tap();
  await expect(page.getByRole('status')).toContainText('요청을 승인해 업무에 반영했습니다');
  // 처리할 것이 없으면 숫자가 없다.
  await expect(inbox).toHaveAccessibleName('내 결정함');
  await inbox.tap();
  await expect(page.getByText('지금 처리할 것이 없습니다')).toBeVisible();
  await expect(page.getByText('내가 책임지는 AI의 결정 요청')).toBeVisible();
  // 내가 넘긴 리뷰가 왜 여기에 없는지와 어디서 보는지도 알려 준다.
  await expect(page.getByText('내가 넘긴 리뷰와 내가 책임자인 업무는 여기에 모이지 않습니다. 업무 화면의 리뷰 열에서 봅니다')).toBeVisible();
  await expect(page.getByRole('main').getByRole('region')).toHaveCount(0);
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
  await Promise.all([lead, carol, dave].map((who) => who.api.dispose()));
});

test('내가 넘긴 리뷰는 위쪽 줄의 개수에 들어가지 않고, 다른 사람이 처리한 것은 탭을 다시 볼 때, 보관과 복원은 바로 개수에 반영된다', async ({ browser }) => {
  const [lead, carol] = await Promise.all([inboxPerson('팀장'), inboxPerson('캐럴')]);
  const project = await addProject(owner, unique('개수 다시 읽기'), lead.user.id, { [carol.user.id]: 'member' });
  // 캐럴이 넘긴 리뷰 둘은 팀장의 차례이고, 팀장이 직접 넘긴 리뷰는 팀장의 차례가 아니다.
  const first = await seedTask(carol, project.publicId, { title: '첫째 리뷰', ownerId: carol.user.publicId });
  await seedReview(carol, first);
  await seedReview(carol, await seedTask(carol, project.publicId, { title: '둘째 리뷰', ownerId: carol.user.publicId }));
  const own = await seedTask(lead, project.publicId, { title: '내가 넘긴 리뷰', ownerId: lead.user.publicId });
  await seedReview(lead, own);

  const desk = await inboxPage(browser, lead, { viewport: { width: 1280, height: 900 } });
  const { page } = desk;
  await page.goto('/decisions');
  const inbox = page.getByRole('link', { name: /^내 결정함/ });
  await expect(inbox).toHaveAccessibleName('내 결정함, 2건');
  const reviews = page.getByRole('region', { name: '리뷰를 기다리는 업무' });
  await expect(reviews.getByRole('link')).toHaveCount(2);
  await expect(reviews.getByRole('link', { name: /내가 넘긴 리뷰/ })).toHaveCount(0);
  // 처리할 것이 있을 때도 내 리뷰가 왜 없는지 알려 준다.
  await expect(page.getByText('내가 넘긴 리뷰와 내가 책임자인 업무는 여기에 모이지 않습니다')).toBeVisible();
  // 결정함에 없어도 권한은 그대로다. 내가 넘긴 업무를 열면 통과 단추가 있다.
  await page.goto(`/projects/${project.publicId}/tasks/${own.id}`);
  await expect(page.getByRole('button', { name: /^통과/ })).toBeVisible();

  // 다른 사람이 한 건을 처리한다(일반 업무의 리뷰는 책임자도 넘길 수 있다). 이 탭은 가만히 있으므로 개수는 그대로다.
  const current = (await (await carol.api.get(`/api/v1/tasks/${first.id}`)).json()).task as SeededTask;
  const passed = await carol.api.patch(`/api/v1/tasks/${first.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: current.version }, params: { step: 'next' } } });
  expect(passed.status(), await passed.text()).toBe(200);
  await expect(inbox).toHaveAccessibleName('내 결정함, 2건');
  // 탭을 가렸다가 다시 보면 개수를 다시 읽는다. 연달아 부르지 않도록 방금 읽었으면 건너뛰므로, 될 때까지 가렸다 보기를 되풀이한다.
  const counts: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().endsWith('/api/v1/decisions/count')) counts.push(sent.url());
  });
  const show = (state: 'hidden' | 'visible') =>
    page.evaluate(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${state}' }); document.dispatchEvent(new Event('visibilitychange'));`);
  await expect(async () => {
    await show('hidden');
    await show('visible');
    await expect(inbox).toHaveAccessibleName('내 결정함, 1건', { timeout: 1000 });
  }).toPass();
  // 가리지 않은 채 보인다는 사건만 거듭 와도, 방금 읽은 뒤에 곧바로 가렸다 봐도 다시 읽지 않는다.
  const before = counts.length;
  await show('visible');
  await show('visible');
  await show('hidden');
  await show('visible');
  await page.waitForTimeout(300);
  expect(counts.length).toBe(before);

  // 프로젝트를 보관하면 그 프로젝트의 것이 빠지고, 복원하면 돌아온다. 화면을 옮기지 않아도 개수가 바뀐다.
  await page.goto(`/projects/${project.publicId}/settings`);
  await expect(inbox).toHaveAccessibleName('내 결정함, 1건');
  await page.getByRole('button', { name: '보관', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '보관' }).click();
  await expect(page.getByRole('note')).toContainText('보관된 프로젝트입니다');
  await expect(inbox).toHaveAccessibleName('내 결정함');
  await page.getByRole('button', { name: '복원' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(inbox).toHaveAccessibleName('내 결정함, 1건');
  expect(desk.errors).toEqual([]);
  await desk.context.close();
  await Promise.all([lead, carol].map((who) => who.api.dispose()));
});

test('내가 올린 수정 요청은 내 결정함의 답을 기다리는 묶음에 나오고 개수에는 들어가지 않는다', async ({ browser }) => {
  const [lead, dave] = await Promise.all([inboxPerson('팀장'), inboxPerson('데이브')]);
  const project = await addProject(owner, unique('보낸 요청'), lead.user.id, { [dave.user.id]: 'member' });
  const task = await seedTask(lead, project.publicId, { title: '배포 점검표 정리', ownerId: lead.user.publicId });
  await seedRequest(dave, task, { priority: 'high' });

  const desk = await inboxPage(browser, dave, { viewport: { width: 1280, height: 900 } });
  const { page } = desk;
  await page.goto('/decisions');
  const sent = page.getByRole('region', { name: '답을 기다리는 내 요청' });
  await expect(sent.getByRole('link', { name: /배포 점검표 정리/ })).toContainText(`책임자 ${lead.user.displayName}`);
  // 내가 처리할 것은 없으므로 위쪽 줄에 숫자가 없고, 무엇이 모이는지 안내가 함께 나온다.
  await expect(page.getByRole('link', { name: /^내 결정함/ })).toHaveAccessibleName('내 결정함');
  await expect(page.getByText('지금 처리할 것이 없습니다')).toBeVisible();

  // 줄을 누르면 그 업무로 가고, 요청을 거두면 묶음에서 사라진다.
  await sent.getByRole('link', { name: /배포 점검표 정리/ }).click();
  await expect(page.getByRole('heading', { name: '배포 점검표 정리', level: 1 })).toBeVisible();
  await page.getByRole('tab', { name: /수정 요청/ }).click();
  await page.getByRole('button', { name: '요청 거두기' }).click();
  await expect(page.getByRole('status')).toContainText('요청을 거뒀습니다');
  await page.getByRole('link', { name: /^내 결정함/ }).click();
  await expect(page.getByText('지금 처리할 것이 없습니다')).toBeVisible();
  await expect(sent).toHaveCount(0);
  expect(desk.errors).toEqual([]);
  await desk.context.close();
  await Promise.all([lead, dave].map((who) => who.api.dispose()));
});

/* 모바일(390px 손가락 기기)의 업무 화면과 업무 상세. 넓은 화면과 같은 자료, 같은 기능을 다른 구성으로 보인다. */

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** 업무를 시작해 진행 중으로 둔다. */
async function seedStarted(who: InboxPerson, task: SeededTask): Promise<void> {
  const response = await who.api.patch(`/api/v1/tasks/${task.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params: { status: 'active' } } });
  expect(response.status(), await response.text()).toBe(200);
}

test('390px 손가락 기기의 칸반은 상태를 골라 그 카드만 보고, 필터는 아래에서 올라오는 창에서 고르며, 카드 메뉴로 상태를 옮긴다', async ({ browser }) => {
  const [lead, carol] = await Promise.all([inboxPerson('팀장'), inboxPerson('캐럴')]);
  const project = await addProject(owner, unique('모바일 칸반'), lead.user.id, { [carol.user.id]: 'member' });
  await seedTask(lead, project.publicId, { title: '할 일 가', ownerId: lead.user.publicId, priority: 'high' });
  await seedTask(lead, project.publicId, { title: '할 일 나', ownerId: carol.user.publicId });
  await seedStarted(carol, await seedTask(lead, project.publicId, { title: '진행 중 다', ownerId: carol.user.publicId }));
  await seedReview(carol, await seedTask(lead, project.publicId, { title: '리뷰 중 라', ownerId: carol.user.publicId, reviewRequired: true }));

  const phone = await inboxPage(browser, lead, PHONE);
  const { page } = phone;
  await page.goto(`/projects/${project.publicId}`);
  const tabs = page.getByRole('tablist', { name: '볼 상태' });
  const cards = page.getByRole('tabpanel').getByRole('link');
  // 상태를 고르는 줄: 네 상태가 개수와 함께 있고 이름으로도 개수를 읽는다. 고르지 않았으면 업무가 있는 진행 중이 먼저 보인다.
  await expect(tabs.getByRole('tab')).toHaveText(['할 일2', '진행 중1', '리뷰 중1', '완료0']);
  await expect(tabs.getByRole('tab', { name: '진행 중, 1건' })).toHaveAttribute('aria-selected', 'true');
  await expect(cards).toHaveText(['진행 중 다']);
  for (const tab of await tabs.getByRole('tab').all()) expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // 열을 옆으로 미는 칸반과 필터 줄은 없다.
  await expect(page.getByRole('region', { name: '할 일' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '담당자' })).toHaveCount(0);
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(await page.evaluate("document.querySelector('main').scrollWidth")).toBeLessThanOrEqual(390);

  // 상태를 고르면 그 상태의 카드만 보이고, 주소에 남아 새로 고쳐도 유지된다.
  await tabs.getByRole('tab', { name: '할 일, 2건' }).tap();
  await expect(cards).toHaveText(['할 일 가', '할 일 나']);
  await expect(page).toHaveURL(/[?&]col=todo/);
  await page.reload();
  await expect(tabs.getByRole('tab', { name: '할 일, 2건' })).toHaveAttribute('aria-selected', 'true');
  await expect(cards).toHaveText(['할 일 가', '할 일 나']);
  // 카드가 없는 상태에는 없다고 알린다.
  await tabs.getByRole('tab', { name: '완료, 0건' }).tap();
  await expect(page.getByRole('tabpanel')).toHaveText('완료 업무가 없습니다');
  await tabs.getByRole('tab', { name: '할 일, 2건' }).tap();

  // 필터 창: 누르는 즉시 적용되고, 창의 단추와 화면 읽기 프로그램에 결과의 수가 보인다.
  const filter = page.getByRole('button', { name: /^필터/ });
  await expect(filter).toHaveAccessibleName('필터');
  await filter.tap();
  const sheet = page.getByRole('dialog', { name: '필터' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('group', { name: '담당자' }).getByRole('button', { name: lead.user.displayName }).tap();
  await expect(sheet.getByRole('button', { name: '1건 보기' })).toBeVisible();
  await expect(sheet.getByRole('status')).toHaveText('4건 중 1건');
  await expect(page.locator('[data-testid=column-cards] a')).toHaveText(['할 일 가']);
  // 창 아래의 단추는 화면 안에 있다.
  await expect(sheet.getByRole('button', { name: '1건 보기' })).toBeInViewport({ ratio: 1 });
  await sheet.getByRole('button', { name: '1건 보기' }).tap();
  await expect(sheet).toBeHidden();
  // 닫으면 포커스가 필터 단추로 돌아가고, 단추에 켜진 필터의 수가 보인다.
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAccessibleName('필터, 1개 켜짐');
  await expect(filter).toContainText('1');
  await expect(tabs.getByRole('tab')).toHaveText(['할 일1', '진행 중0', '리뷰 중0', '완료0']);
  await expect(page).toHaveURL(/col=todo/);
  // 모두 지우고 Esc로 닫아도 포커스가 돌아간다.
  await filter.tap();
  await sheet.getByRole('button', { name: '모두 지우기' }).tap();
  await expect(sheet.getByRole('button', { name: '4건 보기' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAccessibleName('필터');

  // 목록 보기도 같은 필터 단추와 창을 쓴다. 상태는 창에서 고른다.
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).tap();
  await expect(page.getByRole('table')).toBeVisible();
  await filter.tap();
  await sheet.getByRole('group', { name: '상태' }).getByRole('button', { name: '리뷰 중' }).tap();
  await sheet.getByRole('button', { name: '1건 보기' }).tap();
  await expect(page.getByRole('table').getByRole('link')).toHaveText(['리뷰 중 라']);
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: '4건 중 1건' })).toBeVisible();
  await filter.tap();
  await sheet.getByRole('button', { name: '모두 지우기' }).tap();
  await sheet.getByRole('button', { name: '닫기' }).tap();
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '칸반' }).tap();

  // 열이 하나만 보이므로 카드의 메뉴로 상태를 옮긴다. 옮긴 카드는 옮겨 간 상태에 있다.
  await expect(tabs.getByRole('tab', { name: '할 일, 2건' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '할 일 가 상태 바꾸기' }).tap();
  await page.getByRole('menuitem', { name: '시작' }).tap();
  await expect(page.getByRole('status').filter({ hasText: '할 일 가: 시작했습니다' })).toBeVisible();
  await expect(cards).toHaveText(['할 일 나']);
  await tabs.getByRole('tab', { name: '진행 중, 2건' }).tap();
  await expect(cards.filter({ hasText: '할 일 가' })).toHaveCount(1);
  // 좌우 화살표로 상태를 옮긴다.
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: '리뷰 중, 1건' })).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.getByRole('tab', { name: '리뷰 중, 1건' })).toBeFocused();
  await expect(cards).toHaveText(['리뷰 중 라']);
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
  await Promise.all([lead, carol].map((who) => who.api.dispose()));
});

test('390px 손가락 기기의 업무 상세는 화면 아래에 붙은 단추로 단계를 넘기고, 리뷰어가 되돌리고 통과시킨다', async ({ browser }) => {
  const [lead, carol] = await Promise.all([inboxPerson('팀장'), inboxPerson('캐럴')]);
  const project = await addProject(owner, unique('모바일 상세'), lead.user.id, { [carol.user.id]: 'member' });
  const task = await seedTask(lead, project.publicId, { title: '아래 줄로 넘길 업무', ownerId: carol.user.publicId, reviewRequired: true });
  const path = `/projects/${project.publicId}/tasks/${task.id}`;

  const mine = await inboxPage(browser, carol, PHONE);
  const page = mine.page;
  await page.goto(path);
  await expect(page.getByRole('heading', { name: '아래 줄로 넘길 업무', level: 1 })).toBeVisible();
  const bar = page.getByRole('group', { name: '이 단계에서 할 일' });
  const main = page.getByRole('main');
  // 동작 단추는 제목 줄이 아니라 화면 아래에 붙은 줄에 있다. 내용이 짧아도 화면 맨 아래에 놓인다.
  await expect(page.getByRole('group', { name: '상태' })).toHaveCount(0);
  const box = (await bar.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(844);
  expect(box.width).toBe(390);
  await bar.getByRole('button', { name: '시작' }).tap();
  await expect(page.getByRole('status')).toContainText('시작했습니다');
  // 잠깐 뜨는 알림은 좁은 화면에서 위에 떠서 아래에 붙은 동작 줄을 가리지 않는다.
  const toast = (await page.getByRole('status').filter({ hasText: '시작했습니다' }).locator('p').boundingBox())!;
  expect(toast.y + toast.height).toBeLessThan((await bar.boundingBox())!.y);
  // 제목 아래 한 줄에 상태와 지금 단계가 보인다.
  await expect(main.getByText('진행 중', { exact: true }).first()).toBeVisible();
  await expect(main.getByText(/^요건 확정 1\/\d$/)).toBeVisible();
  // 판단 단계에 닿을 때까지 다음 단계로 넘긴다.
  for (let position = 2; position < 8; position += 1) {
    const next = bar.getByRole('button', { name: /^다음 단계: / });
    await next.tap();
    await expect(main.getByText(new RegExp(` ${position}/\\d$`))).toBeVisible();
    if ((await main.getByText('리뷰 중', { exact: true }).count()) > 0) break;
  }
  await expect(main.getByText('리뷰 중', { exact: true }).first()).toBeVisible();
  // 책임자는 자기 업무를 통과시킬 수 없다. 할 수 있는 동작이 없으면 세부 정보 단추만 남는다.
  await expect(bar.getByRole('button')).toHaveText(['세부 정보']);

  // 리뷰어: 되돌리기는 짧게 적혀 있고 어디로 돌아가는지는 이름으로 읽힌다.
  const theirs = await inboxPage(browser, lead, PHONE);
  const review = theirs.page;
  await review.goto(path);
  const reviewBar = review.getByRole('group', { name: '이 단계에서 할 일' });
  const back = reviewBar.getByRole('button', { name: /^수정 요청: .+ 되돌리기$/ });
  await expect(back).toHaveText('수정 요청');
  await expect(reviewBar.getByRole('button', { name: /^통과/ })).toBeVisible();
  for (const button of await reviewBar.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // 긴 글을 내려 읽어도 줄은 화면 아래에 붙어 있다.
  await review.getByRole('tab', { name: '작업 결과' }).tap();
  await expect(reviewBar).toBeInViewport({ ratio: 1 });
  await back.tap();
  await expect(review.getByRole('status')).toContainText('단계로 되돌렸습니다');
  await expect(review.getByRole('main').getByText('진행 중', { exact: true }).first()).toBeVisible();

  // 책임자가 다시 넘기면 리뷰어가 통과시킨다.
  await page.reload();
  await bar.getByRole('button', { name: /^다음 단계: / }).tap();
  await expect(main.getByText('리뷰 중', { exact: true }).first()).toBeVisible();
  await review.reload();
  await reviewBar.getByRole('button', { name: /^통과/ }).tap();
  await expect(review.getByRole('status')).toContainText('아래 줄로 넘길 업무');
  await expect(reviewBar.getByRole('button', { name: /^통과/ })).toHaveCount(0);

  // 한 줄 흐름: 옆으로 밀리지 않고, 단계를 누르면 정보가 아래에 펼쳐진다. 돌아가는 길은 글로 적혀 있다.
  const flow = review.getByRole('region', { name: '업무 흐름' });
  const gate = flow.getByRole('button', { name: /\(판단 단계\): 끝남$/ }).first();
  expect((await gate.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await gate.tap();
  await expect(gate).toHaveAttribute('aria-expanded', 'true');
  const detail = flow.getByRole('region', { name: /단계 정보$/ });
  await expect(detail).toContainText(/수정 요청이 나오면 .+ 단계로 돌아갑니다/);
  await expect(detail.getByRole('listitem')).toHaveCount(2);
  expect(await flow.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await gate.tap();
  await expect(detail).toHaveCount(0);
  expect(await review.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(await review.evaluate("document.querySelector('main').scrollWidth")).toBeLessThanOrEqual(390);
  expect(mine.errors).toEqual([]);
  expect(theirs.errors).toEqual([]);
  await mine.context.close();
  await theirs.context.close();
  await Promise.all([lead, carol].map((who) => who.api.dispose()));
});

test('390px 손가락 기기의 업무 상세는 탭 넷으로 묶이고, 세부 정보는 … 단추로 여는 창에서 고쳐 저장한다', async ({ browser }) => {
  const [lead, carol, dave] = await Promise.all([inboxPerson('팀장'), inboxPerson('캐럴'), inboxPerson('데이브')]);
  const project = await addProject(owner, unique('모바일 탭'), lead.user.id, { [carol.user.id]: 'member', [dave.user.id]: 'member' });
  const task = await seedTask(lead, project.publicId, { title: '탭으로 나눠 볼 업무', ownerId: carol.user.publicId });
  await seedTask(lead, project.publicId, { title: '딸린 하위 업무', parentId: task.id });
  const after = await seedTask(lead, project.publicId, { title: '기다리는 후속 업무' });
  expect((await write(lead.api, `/api/v1/tasks/${after.id}/predecessors`, { taskId: task.id }, { expectedVersion: after.version })).status()).toBe(200);
  await seedRequest(dave, task, { title: '탭으로 나눠 보는 업무' });

  const phone = await inboxPage(browser, lead, PHONE);
  const { page } = phone;
  await page.goto(`/projects/${project.publicId}/tasks/${task.id}`);
  // 탭은 넷이다. 관련 업무에는 하위 업무와 선행과 후속의 수를, 요청과 이력에는 열린 수정 요청의 수를 적는다.
  const tabs = page.getByRole('tablist', { name: '업무 내용 나눠 보기' }).getByRole('tab');
  await expect(tabs).toHaveText(['내용', '작업 결과', '관련 업무2', '요청과 이력1']);
  // 내가 처리할 수정 요청이 있으면 요청과 이력을 먼저 보인다. 수정 요청과 수정 이력이 함께 있다.
  await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true');
  const log = page.getByRole('tabpanel', { name: /요청과 이력/ });
  await expect(log.getByRole('region', { name: '수정 요청' })).toContainText('탭으로 나눠 보는 업무');
  await expect(log.getByRole('region', { name: '수정 이력' })).toBeVisible();
  await expect(log.getByRole('button', { name: '승인하고 반영' })).toBeVisible();
  // 관련 업무: 하위 업무와 선행과 후속이 함께 있다. 하위 업무는 여기서 한 줄로 등록한다.
  await tabs.nth(2).tap();
  const related = page.getByRole('tabpanel', { name: /관련 업무/ });
  await expect(related.getByRole('region', { name: '하위 업무' }).getByRole('link', { name: /딸린 하위 업무/ })).toBeVisible();
  await expect(related.getByRole('region', { name: '선행과 후속 업무' }).getByRole('link', { name: '기다리는 후속 업무' })).toBeVisible();
  await expect(related.getByLabel('새 하위 업무 제목')).toBeVisible();
  // 기다리는 것의 단추를 누르면 그것을 담은 탭이 열린다.
  await tabs.nth(0).tap();
  await expect(page.getByRole('tabpanel', { name: '내용' }).getByRole('region', { name: '내용' })).toBeVisible();
  await page.getByRole('button', { name: '수정 요청 1건' }).tap();
  await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true');
  await tabs.nth(1).tap();
  await expect(page.getByRole('tabpanel', { name: '작업 결과' }).getByRole('region', { name: '작업 결과' })).toBeVisible();

  // 세부 정보의 입력은 화면에 펼쳐 두지 않고 … 단추로 여는 창에 있다.
  await expect(page.getByRole('combobox', { name: '책임자' })).toHaveCount(0);
  const bar = page.getByRole('group', { name: '이 단계에서 할 일' });
  const more = bar.getByRole('button', { name: '세부 정보와 다른 동작' });
  await more.tap();
  const sheet = page.getByRole('dialog', { name: '세부 정보' });
  await expect(sheet).toBeVisible();
  // 덜 쓰는 동작도 창 안에 있다.
  await expect(sheet.getByRole('button', { name: '보류' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: '업무 삭제' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: '업무 취소' })).toBeVisible();
  // Esc로 닫으면 연 단추로 포커스가 돌아간다.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(more).toBeFocused();
  // 책임자와 마감을 고쳐 저장하면 창이 닫히고 제목 아래의 한 줄에 바로 보인다.
  await more.tap();
  await sheet.getByRole('combobox', { name: '책임자' }).selectOption({ label: dave.user.displayName });
  await sheet.getByLabel('마감일', { exact: true }).fill('2027-01-15');
  await sheet.getByRole('button', { name: '저장' }).tap();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('저장했습니다');
  const head = page.getByRole('main');
  await expect(head.getByText(dave.user.displayName, { exact: true }).first()).toBeVisible();
  await expect(head.getByText('1월 15일', { exact: true }).first()).toBeVisible();
  // 창 안의 보류는 창을 닫고 사유를 묻는다. 취소하면 포커스가 … 단추로 돌아간다.
  await more.tap();
  await sheet.getByRole('button', { name: '보류' }).tap();
  await expect(sheet).toBeHidden();
  const reason = page.getByRole('dialog', { name: /보류/ });
  await expect(reason).toBeVisible();
  await reason.getByRole('button', { name: '취소' }).tap();
  await expect(more).toBeFocused();
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(await page.evaluate("document.querySelector('main').scrollWidth")).toBeLessThanOrEqual(390);

  // 폭을 넓히면 같은 화면이 넓은 구성으로 바뀐다: 탭 여섯, 펼쳐 둔 세부 정보. 고른 탭은 그대로다.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole('tablist', { name: '업무 내용 나눠 보기' }).getByRole('tab')).toHaveCount(6);
  await expect(page.getByRole('tab', { name: '작업 결과' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('combobox', { name: '책임자' })).toBeVisible();
  await expect(bar).toHaveCount(0);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
  await Promise.all([lead, carol, dave].map((who) => who.api.dispose()));
});

/* AI 팀원. 사람과 한 목록에 보이되 아바타의 모양과 AI 표시로 구분되고, AI가 통과시키거나 승인한 것은 AI가 한 것으로 보인다. */

/** AI 팀원 계정과 그 계정의 API 연결. manager는 그 계정을 책임지는 사람이다. AI 팀원은 토큰으로 워커 주소를 쓴다(브라우저 세션은 읽기만 된다). */
async function inboxAgent(label: string, manager: InboxPerson): Promise<InboxPerson> {
  const user = await addSignedInAgent(owner, label, apiServerEnv.MANDU_SESSION_SECRET!, manager.user.id);
  return { user, api: await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(user.agentToken!) }), base: '/worker/v1' };
}

async function seedStep(who: InboxPerson, taskId: string, step: 'next' | 'back'): Promise<void> {
  const current = (await (await who.api.get(`${baseOf(who)}/tasks/${taskId}`)).json()).task as SeededTask;
  const response = await who.api.patch(`${baseOf(who)}/tasks/${taskId}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: current.version }, params: { step } } });
  expect(response.status(), await response.text()).toBe(200);
}

/** 그 요소 안의 첫 아바타가 둥근 사각형(AI 팀원)인지. 사람의 아바타는 원이다. */
async function avatarIsSquare(scope: ReturnType<Page['locator']>): Promise<boolean> {
  const avatar = scope.locator('span[aria-hidden="true"]').first();
  await expect(avatar).toHaveClass(/rounded-(sm|full)/);
  return ((await avatar.getAttribute('class')) ?? '').split(' ').includes('rounded-sm');
}

test('구성원에서 내 AI만 골라 바로 추가하고 휴대전화에서도 중복으로 추가할 수 없다', async ({ browser }) => {
  const [lead, member] = await Promise.all([inboxPerson('소유자'), inboxPerson('팀원')]);
  const [first, second, other, disabled] = await Promise.all([
    inboxAgent('Codex', lead), inboxAgent('Claude', lead), inboxAgent('다른 AI', member), inboxAgent('정지된 AI', lead),
  ]);
  await owner.query('update mandu.users set disabled_at = now() where id = $1', [disabled.user.id]);
  const project = await addProject(owner, '만두 개발', lead.user.id, { [member.user.id]: 'member' });
  const url = `/projects/${project.publicId}/settings/members`;
  for (const [target, options] of [[first, {}], [second, PHONE]] as const) {
    const { page, context, errors } = await inboxPage(browser, lead, options);
    await page.goto(url);
    const members = page.getByRole('region', { name: '구성원' });
    const pick = members.getByRole('combobox', { name: '내 AI 팀원 추가' });
    const add = members.getByRole('button', { name: '추가', exact: true });
    await expect(add).toBeDisabled();
    await expect(pick.locator('option')).toHaveCount(target === first ? 3 : 2);
    for (const ai of target === first ? [first, second] : [second]) {
      await expect(pick.getByRole('option', { name: `${ai.user.displayName}(AI)`, exact: true })).toHaveCount(1);
    }
    await pick.selectOption(target.user.publicId);
    await expect(add).toBeEnabled();
    if (target === second) {
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
      await add.tap();
    } else {
      await pick.press('Tab');
      await expect(add).toBeFocused();
      await add.press('Enter');
    }
    await expect(members.getByRole('row').filter({ hasText: target.user.displayName })).toContainText('AI 팀원');
    if (target === first) await expect(pick.locator('option')).toHaveCount(2);
    else await expect(members).toContainText('추가할 수 있는 내 AI 팀원이 없습니다');
    expect(errors).toEqual([]);
    await context.close();
  }
  for (const who of [member, first]) {
    const view = await inboxPage(browser, who);
    await view.page.goto(url);
    await expect(view.page.getByRole('region', { name: '구성원' })).toBeVisible();
    await expect(view.page.getByLabel('내 AI 팀원 추가')).toHaveCount(0);
    await view.context.close();
  }
  await Promise.all([lead, member, first, second, other, disabled].map((who) => who.api.dispose()));
});

test('팀장이 휴대전화에서 이름이 같은 내 AI를 계정 코드 앞자리로 구분해 선택한다', async ({ browser }) => {
  const [lead, admin] = await Promise.all([inboxPerson('소유자'), inboxPerson('팀장')]);
  const [first, second] = await Promise.all([inboxAgent('개발', admin), inboxAgent('개발', admin)]);
  await owner.query("update mandu.users set display_name = '개발' where id in ($1, $2)", [first.user.id, second.user.id]);
  const project = await addProject(owner, '같은 이름 구분', lead.user.id, { [admin.user.id]: 'admin' });
  const { page, context, errors } = await inboxPage(browser, admin, PHONE);
  await page.goto(`/projects/${project.publicId}/settings/members`);
  const pick = page.getByRole('combobox', { name: '내 AI 팀원 추가' });
  await expect(pick.locator('option')).toHaveCount(3);
  for (const ai of [first, second]) {
    await expect(pick.getByRole('option', { name: `개발(AI) [${ai.user.publicId.slice(0, 8)}]` })).toHaveCount(1);
  }
  await pick.selectOption({ label: `개발(AI) [${second.user.publicId.slice(0, 8)}]` });
  await page.getByRole('button', { name: '추가', exact: true }).tap();
  await expect(pick.locator('option')).toHaveCount(2);
  await expect(pick.locator('option').last()).toHaveAttribute('value', first.user.publicId);
  expect(errors).toEqual([]);
  await context.close();
  await Promise.all([lead, admin, first, second].map((who) => who.api.dispose()));
});

test('구성원 표에서 AI 팀원은 둥근 사각형 아바타와 AI 표시, 책임지는 사람과 함께 보이고 역할을 고르거나 소유권을 넘길 수 없다', async ({ browser }) => {
  const [lead, carol] = await Promise.all([inboxPerson('소유자'), inboxPerson('캐럴')]);
  const ai = await inboxAgent('Claude', lead);
  const project = await addProject(owner, unique('AI 구성원 화면'), lead.user.id, { [carol.user.id]: 'member', [ai.user.id]: 'member' });

  const desk = await inboxPage(browser, lead);
  const { page } = desk;
  await page.goto(`/projects/${project.publicId}/settings/members`);
  const members = page.getByRole('region', { name: '구성원' });
  const aiRow = members.getByRole('row').filter({ hasText: ai.user.displayName });
  const humanRow = members.getByRole('row').filter({ hasText: carol.user.displayName });
  await expect(aiRow).toBeVisible();
  // 모양만으로 구분하지 않는다. 이름 옆에 AI라고 적고, 역할 칸에 AI 팀원과 책임지는 사람을 적는다.
  await expect(aiRow.getByText('AI', { exact: true })).toBeVisible();
  await expect(aiRow).toContainText('AI 팀원');
  await expect(aiRow).toContainText(`책임지는 사람 ${lead.user.displayName}`);
  expect([await avatarIsSquare(aiRow), await avatarIsSquare(humanRow)]).toEqual([true, false]);
  await expect(humanRow.getByText('AI', { exact: true })).toHaveCount(0);
  // AI 팀원이 받을 수 없는 역할은 고를 수 없다. 역할을 고르는 칸과 소유권 넘기기가 없고 제외만 있다.
  await expect(aiRow.getByRole('combobox')).toHaveCount(0);
  await expect(aiRow.getByRole('button', { name: '소유권 넘기기' })).toHaveCount(0);
  await expect(aiRow.getByRole('button', { name: '제외' })).toHaveCount(1);
  await expect(humanRow.getByRole('combobox')).toHaveCount(1);
  await expect(humanRow.getByRole('button', { name: '소유권 넘기기' })).toHaveCount(1);

  expect(desk.errors).toEqual([]);

  // 프로젝트 나가기 단추는 서버가 나갈 수 있다고 알린 사람에게만 보인다. 팀원에게는 보이고, 나갈 수 없는 AI 팀원과 소유자에게는 보이지 않는다.
  await expect(page.getByRole('region', { name: '구성원' })).toBeVisible();
  await expect(page.getByRole('button', { name: '프로젝트 나가기' })).toHaveCount(0);
  for (const [who, shown] of [[carol, 1], [ai, 0]] as const) {
    const view = await inboxPage(browser, who);
    await view.page.goto(`/projects/${project.publicId}/settings/members`);
    await expect(view.page.getByRole('region', { name: '구성원' })).toBeVisible();
    await expect(view.page.getByRole('button', { name: '프로젝트 나가기' })).toHaveCount(shown);
    expect(view.errors).toEqual([]);
    await view.context.close();
  }

  // 계정 코드를 아는 소유자가 AI 팀원을 팀장으로 초대하면 서버가 거절하고 그 이유를 보여 준다.
  const outside = await inboxAgent('밖의 AI', lead);
  await page.getByLabel('계정 코드').fill(outside.user.publicId);
  await page.getByLabel('역할', { exact: true }).selectOption({ label: '팀장' });
  await page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(page.getByRole('alert')).toContainText('AI 팀원은 팀원으로만 참여합니다');
  await desk.context.close();

  // 390px의 어두운 화면에서도 같은 것이 보이고 화면이 가로로 밀리지 않는다.
  const phone = await inboxPage(browser, lead, { ...PHONE, colorScheme: 'dark' });
  await phone.page.goto(`/projects/${project.publicId}/settings/members`);
  const narrowRow = phone.page.getByRole('region', { name: '구성원' }).getByRole('row').filter({ hasText: ai.user.displayName });
  await expect(narrowRow.getByText('AI', { exact: true })).toBeVisible();
  await expect(narrowRow).toContainText('AI 팀원');
  expect(await avatarIsSquare(narrowRow)).toBe(true);
  expect(await phone.page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('AI 팀원이 통과시킨 리뷰와 승인한 수정 요청은 이력, 흐름도의 단계 정보, 수정 요청, 결정함과 칸반 카드에서 AI가 한 것으로 보인다', async ({ browser }) => {
  const [lead, carol] = await Promise.all([inboxPerson('소유자'), inboxPerson('캐럴')]);
  const ai = await inboxAgent('Claude', lead);
  const project = await addProject(owner, unique('AI 리뷰 화면'), lead.user.id, { [carol.user.id]: 'member', [ai.user.id]: 'member' });
  // 사람의 일반 업무를 AI 팀원이 리뷰에서 통과시킨다.
  const reviewed = await seedTask(carol, project.publicId, { title: 'AI가 리뷰한 업무', ownerId: carol.user.publicId });
  await seedReview(carol, reviewed);
  await seedStep(ai, reviewed.id, 'next');
  // AI 팀원이 맡은 업무에 사람이 수정을 요청하고 AI 팀원이 승인한다.
  const owned = await seedTask(ai, project.publicId, { title: 'AI가 맡은 업무', ownerId: ai.user.publicId });
  await seedRequest(carol, owned, { priority: 'high' });
  const requestId = ((await (await ai.api.get(`/worker/v1/tasks/${owned.id}`)).json()).task as { changeRequests: Array<{ id: string }> }).changeRequests[0]!.id;
  expect((await write(ai.api, `/worker/v1/change-requests/${requestId}/approve`)).status()).toBe(200);
  // AI 팀원이 리뷰로 넘긴 업무는 사람의 결정함에 AI가 넘긴 것으로 나온다.
  await seedReview(ai, (await (await ai.api.get(`/worker/v1/tasks/${owned.id}`)).json()).task as SeededTask);

  const desk = await inboxPage(browser, lead);
  const { page } = desk;
  const aiName = ai.user.displayName;

  // 이력: 통과시킨 줄에 AI 아바타와 AI 표시가 붙는다. 사람이 넘긴 줄에는 붙지 않는다.
  await page.goto(`/projects/${project.publicId}/tasks/${reviewed.id}`);
  await expect(page.getByRole('heading', { name: 'AI가 리뷰한 업무', level: 1 })).toBeVisible();
  await page.getByRole('tab', { name: /수정 이력/ }).click();
  const history = page.getByRole('region', { name: '수정 이력' }).getByRole('listitem');
  const passed = history.filter({ hasText: aiName }).first();
  await expect(passed).toContainText('완료');
  await expect(passed.getByText('AI', { exact: true })).toBeVisible();
  expect(await avatarIsSquare(passed)).toBe(true);
  const byHuman = history.filter({ hasText: carol.user.displayName }).first();
  await expect(byHuman.getByText('AI', { exact: true })).toHaveCount(0);

  // 흐름도: 리뷰 단계를 고르면 통과시킨 쪽이 AI임이 보인다.
  const flow = page.getByRole('region', { name: '업무 흐름' });
  await flow.getByRole('button', { name: '리뷰 (판단 단계): 끝남' }).click();
  const gate = flow.getByRole('region', { name: '리뷰 단계 정보' });
  await expect(gate).toContainText('통과');
  await expect(gate.getByRole('listitem').filter({ hasText: aiName }).getByText('AI', { exact: true })).toBeVisible();
  // 작업 단계는 사람이 넘겼다.
  await flow.getByRole('button', { name: '작업: 끝남' }).click();
  const work = flow.getByRole('region', { name: '작업 단계 정보' });
  await expect(work).toContainText(carol.user.displayName);
  await expect(work.getByText('AI', { exact: true })).toHaveCount(0);

  // 수정 요청: 요청한 사람은 사람이고, 승인한 쪽에 AI 표시가 붙는다. 책임자도 AI로 보인다.
  await page.goto(`/projects/${project.publicId}/tasks/${owned.id}`);
  await expect(page.getByRole('heading', { name: 'AI가 맡은 업무', level: 1 })).toBeVisible();
  await page.getByRole('tab', { name: /수정 요청/ }).click();
  const request = page.getByRole('region', { name: '수정 요청' }).getByRole('listitem').first();
  await expect(request).toContainText(carol.user.displayName);
  const approvedBy = request.getByText(`${aiName} 님이 승인`);
  await expect(approvedBy).toBeVisible();
  await expect(approvedBy.getByText('AI', { exact: true })).toBeVisible();
  // 고르는 목록처럼 글로만 적는 자리에는 이름 뒤에 (AI)를 적는다.
  await expect(page.getByRole('combobox', { name: '책임자' }).getByRole('option', { name: `${aiName}(AI)` })).toHaveCount(1);
  await expect(page.getByText(`${aiName}(AI) 님이`).first()).toBeVisible();

  // 결정함: AI 팀원이 넘긴 리뷰는 누가 넘겼는지에 AI임이 적힌다.
  await page.goto('/decisions');
  await expect(page.getByRole('region', { name: '리뷰를 기다리는 업무' }).getByRole('link', { name: /AI가 맡은 업무/ })).toContainText(`${aiName}(AI) 님이`);

  // 칸반 카드와 목록: 담당자가 둥근 사각형이고, 올렸을 때와 화면 읽기 프로그램이 읽는 이름에 AI임이 들어 있다.
  await page.goto(`/projects/${project.publicId}`);
  const card = page.getByRole('article').filter({ hasText: 'AI가 맡은 업무' });
  await expect(card.getByTestId('card-owner')).toHaveAttribute('title', `${aiName}(AI)`);
  expect(await avatarIsSquare(card.getByTestId('card-owner'))).toBe(true);
  const humanCard = page.getByRole('article').filter({ hasText: 'AI가 리뷰한 업무' });
  expect(await avatarIsSquare(humanCard.getByTestId('card-owner'))).toBe(false);
  await page.goto(`/projects/${project.publicId}/list`);
  await expect(page.getByRole('row').filter({ hasText: 'AI가 맡은 업무' }).getByText('AI', { exact: true })).toBeVisible();
  expect(desk.errors).toEqual([]);
  await desk.context.close();

  // 390px의 어두운 화면: 요청과 이력 탭에서 같은 표시가 보이고 가로로 밀리지 않는다.
  const phone = await inboxPage(browser, lead, { ...PHONE, colorScheme: 'dark' });
  await phone.page.goto(`/projects/${project.publicId}/tasks/${reviewed.id}`);
  await phone.page.getByRole('tab', { name: /요청과 이력/ }).tap();
  const narrow = phone.page.getByRole('region', { name: '수정 이력' }).getByRole('listitem').filter({ hasText: aiName }).first();
  await expect(narrow.getByText('AI', { exact: true })).toBeVisible();
  expect(await phone.page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect(phone.errors).toEqual([]);
  await phone.context.close();
});

test('책임지는 사람의 받은 초대에 내 AI 팀원에게 온 초대가 구분돼 보이고, 수락하면 AI 팀원이 구성원이 된다', async ({ browser }) => {
  const [lead, boss] = await Promise.all([inboxPerson('소유자'), inboxPerson('책임지는 사람')]);
  const ai = await inboxAgent('Claude', boss);
  const project = await addProject(owner, unique('AI 초대 화면'), lead.user.id);
  expect((await write(lead.api, `/api/v1/projects/${project.publicId}/invitations`, { accountId: ai.user.publicId, role: 'member' })).status()).toBe(201);

  // 390px의 어두운 화면에서 먼저 본다. 누구에게 온 초대인지 보이고 가로로 밀리지 않는다.
  const phone = await inboxPage(browser, boss, { ...PHONE, colorScheme: 'dark' });
  await phone.page.goto('/');
  const narrow = phone.page.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: project.name });
  await expect(narrow).toContainText(`내 AI 팀원 ${ai.user.displayName}에게 온 초대`);
  expect(await phone.page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  for (const button of await narrow.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(phone.errors).toEqual([]);
  await phone.context.close();

  const desk = await inboxPage(browser, boss);
  const { page } = desk;
  await page.goto('/');
  const invitation = page.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: project.name });
  // 나에게 온 초대가 아니라 내 AI 팀원에게 온 초대임을 글과 AI 표시로 알린다.
  await expect(invitation).toContainText(`내 AI 팀원 ${ai.user.displayName}에게 온 초대`);
  await expect(invitation).toContainText(`${lead.user.displayName} 님이 팀원으로 초대`);
  await expect(invitation.getByText('AI', { exact: true })).toBeVisible();
  expect(await avatarIsSquare(invitation.locator('span.inline-flex').filter({ hasText: ai.user.displayName }))).toBe(true);
  // 단추의 이름에 누구의 초대인지가 들어 있다.
  await invitation.getByRole('button', { name: `${ai.user.displayName}에게 온 초대 수락` }).click();
  await expect(page.getByRole('status')).toContainText(`${ai.user.displayName} 계정이 ${project.name}에 참여했습니다`);
  // 들어간 것은 AI 팀원이다. 나는 그 프로젝트의 구성원이 아니므로 첫 화면에 그대로 있고 참여 중인 프로젝트에도 없다.
  await expect(page.getByRole('heading', { name: '프로젝트', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: '받은 초대' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '참여 중' })).not.toContainText(project.name);
  expect(desk.errors).toEqual([]);
  await desk.context.close();

  // 소유자의 구성원 표에 AI 팀원이 책임지는 사람과 함께 나온다.
  const mine = await inboxPage(browser, lead);
  await mine.page.goto(`/projects/${project.publicId}/settings/members`);
  const row = mine.page.getByRole('region', { name: '구성원' }).getByRole('row').filter({ hasText: ai.user.displayName });
  await expect(row).toContainText(`책임지는 사람 ${boss.user.displayName}`);
  await mine.context.close();
});

/** 화면에 보인 명령을 붙일 서버의 터미널에서 친 것처럼 실행한다. 홈 폴더만 빈 폴더로 바꾸고, 코드는 물을 때 표준 입력으로 준다. */
function runPasted(command: string, home: string, code: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', command], { env: { HOME: home, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (exit) => resolve({ code: exit, stdout, stderr }));
    child.stdin.end(`${code}\n`);
  });
}

/** 바뀐 창의 그림. MANDU_SHOTS_DIR을 줄 때만 남긴다. */
async function dialogShots(page: Page, name: string): Promise<void> {
  if (process.env.MANDU_SHOTS_DIR === undefined) return;
  const size = page.viewportSize()!;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.screenshot({ path: `${process.env.MANDU_SHOTS_DIR}/${name}-${width}-${theme}.png`, animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize(size);
}

test('내 설정의 내 AI 팀원에서 서버를 붙이고, 다시 붙이고, 코드를 취소하고, 끊는다. 코드는 한 번만 보이고 화면의 명령은 그대로 실행된다', async ({ browser }) => {
  const [boss, stranger, nobody] = await Promise.all([inboxPerson('책임지는 사람'), inboxPerson('다른 책임자'), inboxPerson('AI가 없는 사람')]);
  const [ai, othersAi] = await Promise.all([inboxAgent('Claude', boss), inboxAgent('남의 AI', stranger)]);
  const project = await addProject(owner, unique('서버 화면'), boss.user.id, { [ai.user.id]: 'member' });
  const statusOf = async (token: string) => {
    const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(token) });
    const status = (await context.get('/worker/v1/me')).status();
    await context.dispose();
    return status;
  };

  const desk = await inboxPage(browser, boss, { viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const { page } = desk;
  await page.goto('/settings');
  const panel = page.getByRole('region', { name: '내 AI 팀원' });
  // 내가 책임지는 AI만 보인다. 남이 책임지는 AI는 목록에 없다.
  const mine = panel.getByRole('region', { name: ai.user.displayName });
  await expect(mine).toBeVisible();
  await expect(mine.getByText('AI', { exact: true })).toBeVisible();
  await expect(panel).not.toContainText(othersAi.user.displayName);
  const servers = mine.getByRole('list', { name: `${ai.user.displayName}의 서버` }).getByRole('listitem');
  await expect(servers).toHaveCount(1);
  await expect(servers.first()).toContainText('dev-host');
  await expect(servers.first()).toContainText('사용 중');
  await expect(servers.first()).toContainText('토큰 만료');

  // 서버 붙이기: 이름 없이는 만들지 않고 입력 옆에서 알린다.
  const attach = mine.getByRole('button', { name: `${ai.user.displayName}에 서버 붙이기` });
  await attach.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('일회용 등록 코드를 만듭니다');
  await expect(dialog.getByLabel('서버 이름')).toBeFocused();
  await dialog.getByRole('button', { name: '코드 만들기' }).click();
  await expect(dialog.getByRole('alert')).toContainText('서버 이름은 1자에서 40자');
  // 이미 붙어 있는 이름은 서버가 거절하고 같은 자리에서 알린다.
  await dialog.getByLabel('서버 이름').fill('DEV-HOST');
  await dialog.getByLabel('서버 이름').press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('같은 이름의 서버가 이미 붙어 있습니다');
  // 서버가 거절한 요청(400) 하나만 브라우저의 기록에 남는다. 그 밖의 오류는 없어야 한다.
  expect(desk.errors).toEqual([expect.stringContaining('400')]);
  desk.errors.length = 0;
  await dialog.getByLabel('서버 이름').fill('dev3');
  await dialog.getByLabel('서버 이름').press('Enter');

  // 코드와 붙여 넣을 명령이 한 번 보인다. 10분 뒤 끝나고 한 번만 쓴다는 것을 알린다.
  await expect(dialog.getByRole('heading', { name: 'dev3 서버에 붙여 넣기' })).toBeVisible();
  await expect(dialog).toContainText('이 창을 닫으면 코드를 다시 볼 수 없습니다');
  await expect(dialog).toContainText('만든 뒤 10분');
  await expect(dialog).toContainText('한 번만 쓸 수 있습니다');
  const [commandBox, codeBox] = [dialog.locator('code').nth(0), dialog.locator('code').nth(1)];
  const command = (await commandBox.textContent())!;
  const code = (await codeBox.textContent())!;
  expect(code).toMatch(/^mandu_enr_[A-Za-z0-9_-]{43}$/);
  expect(command).toBe(`mkdir -p ~/.local/share/mandu && curl -fsS ${apiUrl}/cli/mandu.mjs -o ~/.local/share/mandu/mandu.mjs && node ~/.local/share/mandu/mandu.mjs enroll --url ${apiUrl}`);
  // 코드는 명령에 넣지 않는다(프로세스 목록과 셸 기록). 주소와 브라우저 저장소에도 없다.
  expect(command).not.toContain('mandu_enr_');
  const stored = () => page.evaluate<string>('JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }, window.location.href, document.cookie])');
  expect(await stored()).not.toContain('mandu_enr_');
  await dialog.getByRole('button', { name: '명령 복사' }).click();
  await expect(page.getByRole('status').filter({ hasText: '명령을 복사했습니다' })).toBeVisible();
  expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe(command);
  await dialog.getByRole('button', { name: '코드 복사' }).click();
  expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe(code);

  // 붙일 서버에서: 화면의 명령을 그대로 실행하고, 물을 때 코드를 붙여 넣는다.
  const home = mkdtempSync(join(tmpdir(), 'mandu-pasted-'));
  const first = await runPasted(command, home, code);
  expect(first.code, first.stderr).toBe(0);
  expect(first.stdout).toContain('이 서버를 붙였습니다');
  expect(first.stdout).toContain('claude mcp add --scope user mandu');
  expect(first.stdout + first.stderr).not.toContain('mandu_enr_');
  const tokenFile = join(home, '.config', 'mandu', new URL(apiUrl).host.replace(/[^A-Za-z0-9.-]/g, '_'), 'agent.token');
  expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  const firstToken = readFileSync(tokenFile, 'utf8').trim();
  expect(await statusOf(firstToken)).toBe(200);

  // 붙으면 창이 스스로 알리고 코드를 지운다. 닫으면 목록에 새 서버가 호스트와 함께 보인다.
  await expect(dialog.getByRole('heading', { name: '서버가 붙었습니다' })).toBeVisible({ timeout: 10_000 });
  await expect(dialog).toContainText(`dev3 서버가 ${ai.user.displayName} 계정에 붙었습니다`);
  expect(await page.content()).not.toContain('mandu_enr_');
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'dev3 서버를 붙였습니다' })).toBeVisible();
  await expect(attach).toBeFocused();
  await expect(servers).toHaveCount(2);
  const dev3 = servers.filter({ hasText: 'dev3' });
  await expect(dev3).toContainText('사용 중');
  await expect(dev3).toContainText(hostname());

  // 다시 붙이기: 줄의 메뉴에서 고른다. 명령에 --replace가 붙고, 새 코드를 쓰는 순간 그 서버의 옛 토큰이 끝난다.
  await dev3.getByRole('button', { name: 'dev3 서버의 동작' }).click();
  await page.getByRole('menuitem', { name: '다시 붙이기' }).click();
  await expect(dialog.getByRole('heading', { name: 'dev3 서버 다시 붙이기' })).toBeVisible();
  await expect(dialog).toContainText('코드를 쓰는 순간 이 서버의 지금 토큰은 끝납니다');
  await dialog.getByRole('button', { name: '코드 만들기' }).click();
  await expect(dialog.getByRole('heading', { name: 'dev3 서버에 붙여 넣기' })).toBeVisible();
  const again = (await dialog.locator('code').nth(0).textContent())!;
  expect(again).toBe(`${command} --replace --account ${ai.user.publicId}`);
  const second = await runPasted(again, home, (await dialog.locator('code').nth(1).textContent())!);
  expect(second.code, second.stderr).toBe(0);
  const secondToken = readFileSync(tokenFile, 'utf8').trim();
  expect(secondToken).not.toBe(firstToken);
  expect([await statusOf(firstToken), await statusOf(secondToken), await statusOf(ai.user.agentToken!)]).toEqual([401, 200, 200]);
  await expect(dialog.getByRole('heading', { name: '서버가 붙었습니다' })).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(servers).toHaveCount(2);

  // 다른 도구에서 쓸 때는 도구를 고른다. 명령에 --tool이 붙고, 토큰 파일이 따로 생기고, 그 도구의 등록과 설치를 안내한다.
  await attach.click();
  await expect(dialog.getByLabel('AI 도구')).toHaveValue('claude');
  await dialog.getByLabel('서버 이름').fill('dev-codex');
  await dialog.getByLabel('AI 도구').selectOption('codex');
  await dialogShots(page, 'attach-ask');
  await dialog.getByRole('button', { name: '코드 만들기' }).click();
  const forCodex = (await dialog.locator('code').nth(0).textContent())!;
  expect(forCodex).toBe(`${command} --tool codex`);
  await expect(dialog).toContainText('Codex에서 Mandu의 업무 도구를 쓰고');
  const third = await runPasted(forCodex, home, (await dialog.locator('code').nth(1).textContent())!);
  expect(third.code, third.stderr).toBe(0);
  expect(third.stdout).toMatch(/ mcp install --tool codex .*codex\.token\n/);
  expect(third.stdout).toMatch(/ hooks install --tool codex .*codex\.token\n/);
  expect(third.stdout).not.toContain('claude mcp add');
  expect(await statusOf(readFileSync(tokenFile.replace('agent.token', 'codex.token'), 'utf8').trim())).toBe(200);
  expect(readFileSync(tokenFile, 'utf8').trim()).toBe(secondToken);
  await expect(dialog.getByRole('heading', { name: '서버가 붙었습니다' })).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(servers).toHaveCount(3);

  // 코드를 쓰지 않고 창을 닫으면 코드는 화면에서 사라지고, 열린 코드가 있다는 줄만 남는다. 거기서 취소한다.
  await attach.click();
  await dialog.getByLabel('서버 이름').fill('dev4');
  await dialog.getByRole('button', { name: '코드 만들기' }).click();
  const unused = (await dialog.locator('code').nth(1).textContent())!;
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.content()).not.toContain('mandu_enr_');
  expect(await stored()).not.toContain('mandu_enr_');
  const open = mine.getByRole('note').filter({ hasText: 'dev4 서버를 붙이는 코드가 열려 있습니다' });
  await expect(open).toBeVisible();
  await open.getByRole('button', { name: 'dev4 서버의 코드 취소' }).click();
  await expect(page.getByRole('status').filter({ hasText: '등록 코드를 취소했습니다' })).toBeVisible();
  await expect(open).toHaveCount(0);
  const canceled = await runPasted(command, mkdtempSync(join(tmpdir(), 'mandu-pasted-')), unused);
  expect(canceled.code).toBe(1);
  expect(canceled.stderr).toContain('등록하지 못했습니다');
  // 창 안에서도 취소한다. 취소하면 창이 닫히고 열린 코드가 남지 않는다.
  await attach.click();
  await dialog.getByLabel('서버 이름').fill('dev5');
  await dialog.getByRole('button', { name: '코드 만들기' }).click();
  await expect(dialog.locator('code').nth(1)).toContainText('mandu_enr_');
  await dialog.getByRole('button', { name: '코드 취소' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(mine.getByRole('note')).toHaveCount(0);
  await expect(servers).toHaveCount(3);

  // 끊기: 확인 창에서 Esc로 그만두면 그대로이고, 끊으면 그 서버의 토큰만 끝난다.
  const menuButton = dev3.getByRole('button', { name: 'dev3 서버의 동작' });
  await menuButton.click();
  await page.getByRole('menuitem', { name: '끊기' }).click();
  await expect(dialog.getByRole('heading', { name: 'dev3 서버를 끊을까요?' })).toBeVisible();
  await expect(dialog).toContainText('이 서버가 한 일의 기록은 남습니다');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await statusOf(secondToken)).toBe(200);
  await menuButton.click();
  await page.getByRole('menuitem', { name: '끊기' }).click();
  await dialog.getByRole('button', { name: '끊기' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'dev3 서버를 끊었습니다' })).toBeVisible();
  await expect(servers).toHaveCount(2);
  await expect(mine.getByRole('list', { name: `${ai.user.displayName}의 끊은 서버` })).toContainText('dev3');
  expect([await statusOf(secondToken), await statusOf(ai.user.agentToken!)]).toEqual([401, 200]);

  // 업무 이력: AI 팀원이 한 변경 옆에 그 서버의 이름이 보인다. 사람이 한 변경에는 없다.
  const task = await seedTask(ai, project.publicId, { title: '서버 이름이 남는 업무', ownerId: ai.user.publicId });
  const renamed = await boss.api.patch(`/api/v1/tasks/${task.id}`, { headers: { origin: apiUrl }, data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params: { priority: 'high' } } });
  expect(renamed.status(), await renamed.text()).toBe(200);
  await page.goto(`/projects/${project.publicId}/tasks/${task.id}`);
  await page.getByRole('tab', { name: /수정 이력/ }).click();
  const history = page.getByRole('region', { name: '수정 이력' }).getByRole('listitem');
  await expect(history.filter({ hasText: ai.user.displayName }).first()).toContainText('dev-host 서버에서');
  await expect(history.filter({ hasText: boss.user.displayName }).first()).not.toContainText('서버에서');
  expect(desk.errors).toEqual([]);
  await desk.context.close();

  // 390px 손가락 기기의 어두운 화면: 가로로 밀리지 않고, 누르는 요소는 44px 이상이며, 코드 창이 화면 안에 있다.
  const phone = await inboxPage(browser, boss, { ...PHONE, colorScheme: 'dark' });
  await phone.page.goto('/settings');
  const narrow = phone.page.getByRole('region', { name: '내 AI 팀원' });
  await expect(narrow.getByRole('list', { name: `${ai.user.displayName}의 서버` }).getByRole('listitem')).toHaveCount(2);
  expect(await phone.page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  for (const button of await narrow.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await narrow.getByRole('button', { name: 'dev-host 서버의 동작' }).tap();
  for (const item of await phone.page.getByRole('menuitem').all()) {
    const box = (await item.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await phone.page.keyboard.press('Escape');
  await narrow.getByRole('button', { name: `${ai.user.displayName}에 서버 붙이기` }).tap();
  const sheet = phone.page.getByRole('dialog');
  await sheet.getByLabel('서버 이름').fill('휴대전화에서 만든 서버');
  await sheet.getByRole('button', { name: '코드 만들기' }).tap();
  await expect(sheet.locator('code').nth(1)).toContainText('mandu_enr_');
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await phone.page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  for (const button of await sheet.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await sheet.getByRole('button', { name: '코드 취소' }).tap();
  await expect(phone.page.getByRole('dialog')).toHaveCount(0);
  await expect(narrow.getByRole('note')).toHaveCount(0);
  expect(phone.errors).toEqual([]);
  await phone.context.close();

  // 책임지는 AI가 없는 사람과 AI 팀원 계정의 내 설정에는 이 패널이 없다.
  for (const who of [nobody, ai]) {
    const other = await inboxPage(browser, who);
    await other.page.goto('/settings');
    await expect(other.page.getByRole('region', { name: '계정', exact: true })).toBeVisible();
    await expect(other.page.getByRole('region', { name: '내 AI 팀원' })).toHaveCount(0);
    expect(other.errors).toEqual([]);
    await other.context.close();
  }
});

/* 결정 요청의 화면. AI가 토큰으로 올리고, 그 AI를 책임지는 사람이 결정함에서 결정 화면으로 가 답한다. */

const DECISION = {
  question: '서버 재연결 주기를 며칠로 할까요?',
  background: '연결 정보가 유출되면 계속 악용될 수 있어, 일정 기간마다 다시 연결하게 하려고 합니다. 주기가 정해져야 만료 기능을 완성할 수 있습니다.',
  options: [
    { name: '180일', impact: '서버마다 1년에 두 번 다시 연결합니다. 관리 부담과 보안의 균형이 맞습니다.', reversible: true },
    { name: '90일', impact: '유출 시 피해 기간이 짧아지지만 1년에 네 번 다시 연결합니다.', reversible: true },
    { name: '제한 없음', impact: '다시 연결할 일이 없지만 유출되면 직접 해제할 때까지 악용됩니다.', reversible: false },
  ],
  recommended: 1,
  recommendReason: '두 번이면 부담이 작고 유출돼도 반년 안에 끝납니다.',
  blocking: true,
};

async function seedDecisions(projectName = unique('결정 화면')) {
  const [lead, carol] = await Promise.all([inboxPerson('소유자'), inboxPerson('캐럴')]);
  const user = await addSignedInAgent(owner, 'Claude', apiServerEnv.MANDU_SESSION_SECRET!, lead.user.id);
  const ai: InboxPerson = { user, base: '/worker/v1', api: await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { authorization: `Bearer ${user.agentToken!}` } }) };
  const project = await addProject(owner, projectName, lead.user.id, { [carol.user.id]: 'member', [user.id]: 'member' });
  let task = await seedTask(ai, project.publicId, { title: '둘째 개발 서버 붙이기', goal: '둘째 서버에서도 AI가 일한다', ownerId: user.publicId });
  for (const params of [{ status: 'active' }, { step: 'next' }]) {
    const response = await ai.api.patch(`/worker/v1/tasks/${task.id}`, { data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params } });
    expect(response.status(), await response.text()).toBe(200);
    task = (await response.json()).task as SeededTask;
  }
  const ask = async (over: Partial<typeof DECISION> & { dueAt?: string } = {}): Promise<string> => {
    const response = await write(ai.api, `/worker/v1/tasks/${task.id}/decision-requests`, { ...DECISION, ...over });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).decisionId as string;
  };
  return { lead, carol, ai, project, task, ask, dispose: () => Promise.all([lead, carol, ai].map((who) => who.api.dispose())) };
}

/** 그림을 남길 폴더. 사람이 눈으로 확인할 때만 준다. */
const SHOTS_DIR = process.env.MANDU_SHOTS_DIR;
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  // 잠깐 뜨는 알림이 그림을 가리지 않게 한다.
  await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(0, { timeout: 10_000 });
  const size = page.viewportSize()!;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    // 색이 바뀌는 짧은 전환이 끝난 모습을 찍는다.
    await page.screenshot({ path: `${SHOTS_DIR}/${name}-${size.width}-${theme}.png`, animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

for (const device of ['phone', 'desk'] as const) {
  const size = device === 'phone' ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 900 } };
  test(`${size.viewport.width}px에서 답변 기한을 확인하고 미룬 요청을 다시 꺼낼 수 있다`, async ({ browser }) => {
    const t = await seedDecisions('만두 개발');
    const later = '연결 만료를 며칠 전에 알릴까요?';
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await t.ask({
      question: later, blocking: false, dueAt: future,
      options: [{ name: '7일 전', impact: '재연결할 여유가 있습니다', reversible: true }, { name: '하루 전', impact: '바로 처리해야 합니다', reversible: true }],
    });
    const soon = Date.now() + 3000;
    await t.ask({ dueAt: new Date(soon).toISOString() });
    const { page, context, errors } = await inboxPage(browser, t.lead, { ...size, timezoneId: 'Asia/Seoul' });
    await expect.poll(() => Date.now()).toBeGreaterThan(soon);
    await page.goto(`/projects/${t.project.publicId}/dashboard`);
    const box = page.getByRole('region', { name: '처리할 사항 2건' });
    await expect(box.getByRole('link').first()).toContainText('기한 초과');
    await expect(box.getByRole('link').last()).not.toContainText('기한 초과');
    const local = new Date(Date.parse(future) + 9 * 3_600_000);
    const year = local.getUTCFullYear() === new Date(soon + 9 * 3_600_000).getUTCFullYear() ? '' : `${local.getUTCFullYear()}년 `;
    const label = `답변 기한 ${year}${local.getUTCMonth() + 1}월 ${local.getUTCDate()}일`;
    await expect(box.getByRole('link').last()).toContainText(label);
    await shots(page, 'due-dashboard');
    await box.getByRole('link', { name: new RegExp(later.slice(0, 5)) }).click();
    await expect(page.getByText(label, { exact: false })).toBeVisible();
    const choice = page.getByRole('radio').first();
    await choice.click();
    await page.getByRole('button', { name: '나중에 답하기' }).click();
    await expect(page.getByRole('button', { name: '결정 요청으로 돌리기' })).toBeEnabled();
    await expect(choice).toBeChecked();
    await page.goto('/decisions');
    const active = page.getByRole('region', { name: '결정 요청', exact: true });
    const deferred = page.getByRole('region', { name: '나중에 답할 요청' });
    await expect(active.getByRole('link')).toContainText('기한 초과');
    await expect(deferred.getByRole('link')).toContainText(later);
    await expect(deferred).toContainText(label);
    expect(await page.evaluate("document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth")).toBe(0);
    await shots(page, 'due-inbox');
    await deferred.getByRole('link').click();
    await page.getByRole('button', { name: '결정 요청으로 돌리기' }).click();
    await expect(page.getByRole('button', { name: '나중에 답하기' })).toBeEnabled();
    await page.goto('/decisions');
    await expect(active.getByRole('link')).toHaveCount(2);
    await expect(deferred).toHaveCount(0);
    await active.getByRole('link').first().click();
    await expect(page.getByText('기한 초과', { exact: true })).toBeVisible();
    await shots(page, 'due-detail');
    expect(errors).toEqual([]);
    await context.close();
    await t.dispose();
  });

  test(`${size.viewport.width}px에서 결정함의 결정 요청을 열어 선택지를 고르고 결정하면 개수가 줄고 업무에 남는다`, async ({ browser }) => {
    test.setTimeout(90_000);
    const t = await seedDecisions();
    await t.ask({ question: '첫 화면에 어떤 정보를 먼저 보여 줄까요?', blocking: false, options: [{ name: '오늘 할 일', impact: '바로 일을 시작합니다', reversible: true }, { name: '프로젝트 목록', impact: '전체를 먼저 봅니다', reversible: true }] });
    await t.ask();
    expect((await write(t.ai.api, `/worker/v1/tasks/${t.task.id}/agent-decisions`, { content: '등록 코드의 유효 시간은 10분으로 정했습니다', reason: '입력에 충분하고 유출 위험이 작음' })).status()).toBe(201);
    await seedReview(t.carol, await seedTask(t.carol, t.project.publicId, { title: '모바일 환경에서 필터 리디자인', ownerId: t.carol.user.publicId }));

    const opened = await inboxPage(browser, t.lead, size);
    const { page } = opened;
    const fits = async () => {
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(size.viewport.width);
      expect(await page.evaluate("(() => { const main = document.querySelector('main'); return main.scrollWidth - main.clientWidth; })()")).toBe(0);
    };
    await page.goto('/decisions');
    const inbox = page.getByRole('navigation', { name: '내 알림과 계정' }).getByRole('link', { name: /^내 결정함/ });
    await expect(inbox).toHaveAccessibleName('내 결정함, 3건');
    // 결정 요청이 맨 위 묶음이고, 작업이 멈춘 것이 먼저다.
    await expect(page.getByRole('main').getByRole('region').first()).toHaveAccessibleName('결정 요청');
    const rows = page.getByRole('region', { name: '결정 요청' }).getByRole('link');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(DECISION.question);
    for (const part of ['AI 권장: 180일', `${t.project.name}, 둘째 개발 서버 붙이기`, '작업 멈춤', 'Claude']) await expect(rows.first()).toContainText(part);
    await expect(rows.last()).toContainText('다른 작업 진행 중');
    await fits();
    await shots(page, '1-inbox');

    await rows.first().click();
    await expect(page).toHaveURL(/\/decisions\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: DECISION.question, level: 1 })).toBeVisible();
    await expect(inbox).toHaveAttribute('aria-current', 'page');
    // 권장안은 표시만 하고 고르지 않는다. 고르기 전에는 결정할 수 없다.
    const group = page.getByRole('group', { name: '선택지' });
    await expect(group.getByRole('radio')).toHaveCount(4);
    await expect(group.getByText('AI 권장')).toHaveCount(1);
    expect(await group.getByRole('radio', { checked: true }).count()).toBe(0);
    const bar = page.getByRole('group', { name: '결정', exact: true });
    await expect(bar.getByRole('button', { name: '결정하기' })).toBeDisabled();
    await expect(bar.getByRole('button', { name: '추가 설명 요청' })).toBeEnabled();
    await shots(page, '2-decision-start');

    // 직접 입력은 글을 적어야 결정할 수 있다.
    await group.getByText('선택지에 없는 답변을 작성합니다').click();
    await expect(bar.getByRole('button', { name: '입력한 내용으로 결정' })).toBeDisabled();
    await group.getByRole('textbox', { name: '직접 입력' }).fill('120일');
    await expect(bar.getByRole('button', { name: '입력한 내용으로 결정' })).toBeEnabled();
    // 상자 어디를 눌러도 골라진다.
    await group.getByText(DECISION.options[0]!.impact).click();
    const submit = bar.getByRole('button', { name: '180일로 결정' });
    await expect(submit).toBeEnabled();
    await page.getByLabel('의견 (선택)').fill('만료 전에 알림이 있으면 좋겠습니다');
    await fits();
    if (device === 'phone') {
      // 단추는 화면 아래에 붙어 있고, 누르는 것의 높이는 44px 이상이다.
      const box = (await submit.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      expect(box.y).toBeGreaterThan(844 - 80);
      for (const button of await bar.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      for (const label of await group.locator('label').all()) expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('main').evaluate((main) => main.scrollTo(0, 0));
    await shots(page, '2-decision-picked');
    await page.getByRole('main').evaluate((main) => main.scrollTo(0, main.scrollHeight));
    await shots(page, '2-decision-bottom');
    await submit.click();
    await expect(page.getByRole('status')).toContainText('결정했습니다');
    await expect(page.getByRole('region', { name: '결정 내용' })).toContainText('만료 전에 알림이 있으면 좋겠습니다');
    await expect(page.getByRole('radio')).toHaveCount(0);
    await expect(inbox).toHaveAccessibleName('내 결정함, 2건');
    await shots(page, '3-decision-done');

    // 업무 상세: 대기와 완료가 함께 보이고, AI가 정한 사항이 이어진다.
    await page.getByRole('link', { name: '둘째 개발 서버 붙이기' }).click();
    const list = page.getByRole('region', { name: '결정 사항' });
    await expect(list.getByRole('link').first()).toContainText('결정 대기');
    await expect(list.getByRole('link').last()).toContainText('결정 완료');
    for (const part of ['180일', '의견: 만료 전에 알림이 있으면 좋겠습니다', t.lead.user.displayName]) await expect(list.getByRole('link').last()).toContainText(part);
    await expect(page.getByRole('region', { name: 'AI가 정한 사항' })).toContainText('사유: 입력에 충분하고 유출 위험이 작음');
    await fits();
    await shots(page, '4-task');
    // 이력에는 요청과 답변이 질문과 함께 남는다.
    await page.getByRole('tab', { name: device === 'phone' ? /요청과 이력/ : /수정 이력/ }).click();
    const answered = page.getByRole('region', { name: '수정 이력' }).getByRole('listitem').filter({ hasText: '결정 완료' }).first();
    await expect(answered).toContainText(DECISION.question);
    await expect(answered).toContainText('180일');
    if (device === 'desk') await shots(page, '4-task-history');
    expect(opened.errors).toEqual([]);
    await opened.context.close();
    await t.dispose();
  });
}

test('추가 설명을 요청하면 결정함에서 빠지고, 그사이 설명이 붙은 요청에는 다시 읽은 뒤에만 결정할 수 있으며, 남은 읽기만 한다', async ({ browser }) => {
  test.setTimeout(60_000);
  const t = await seedDecisions();
  const id = await t.ask();
  const opened = await inboxPage(browser, t.lead, PHONE);
  const { page } = opened;
  await page.goto(`/decisions/${id}`);
  const inbox = page.getByRole('link', { name: /^내 결정함/ }).first();
  await page.getByLabel('의견 (선택)').fill('90일이면 몇 대를 다시 연결하나요?');
  await page.getByRole('button', { name: '추가 설명 요청' }).click();
  await expect(page.getByRole('note').filter({ hasText: '추가 설명을 기다리고 있습니다' })).toBeVisible();
  await expect(page.getByRole('button', { name: '추가 설명 요청' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '추가 설명' })).toContainText('90일이면 몇 대를 다시 연결하나요?');
  await expect(inbox).toHaveAccessibleName('내 결정함');

  // 화면을 열어 둔 사이 AI가 설명을 붙이면, 보지 못한 내용에 답이 붙지 않는다. 다시 읽고 고른다.
  await page.getByRole('radio', { name: /^90일/ }).check();
  expect((await write(t.ai.api, `/worker/v1/decision-requests/${id}/explain`, { text: '두 대입니다.' })).status()).toBe(200);
  await page.getByRole('button', { name: '90일로 결정' }).click();
  await expect(page.getByRole('region', { name: '추가 설명' })).toContainText('두 대입니다.');
  await expect(page.getByRole('region', { name: '결정 내용' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '결정하기' })).toBeDisabled();
  await shots(page, '5-clarified');

  // 책임지는 사람이 아닌 구성원에게는 고르는 것과 단추가 없다. 칸반 카드에는 결정 대기가 보이고, 리뷰로 넘길 수 없는 까닭을 알린다.
  const other = await inboxPage(browser, t.carol, { viewport: { width: 1280, height: 900 } });
  await other.page.goto(`/decisions/${id}`);
  await expect(other.page.getByRole('note').filter({ hasText: `${t.lead.user.displayName} 님이 결정합니다` })).toBeVisible();
  await expect(other.page.getByRole('radio')).toHaveCount(0);
  await expect(other.page.getByRole('region', { name: '선택지' })).toContainText('AI 권장');
  await expect(other.page.getByRole('button', { name: /결정|추가 설명/ })).toHaveCount(0);
  await shots(other.page, '6-readonly');
  await other.page.goto(`/projects/${t.project.publicId}`);
  await expect(other.page.locator(`[data-task="${t.task.id}"]`)).toContainText('결정 대기');
  await shots(other.page, '7-board');
  await page.goto(`/projects/${t.project.publicId}/tasks/${t.task.id}`);
  await expect(page.getByText('결정 대기 중인 요청이 있어 리뷰로 넘기거나 완료할 수 없습니다')).toBeVisible();
  await expect(page.getByRole('button', { name: /리뷰 요청|다음/ })).toHaveCount(0);
  await shots(page, '8-task-paused');
  // 영어로도 열린다.
  await page.evaluate("localStorage.setItem('mandu-lang', 'en')");
  await page.goto(`/decisions/${id}`);
  await expect(page.getByRole('button', { name: 'Ask for details' })).toBeVisible();
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  expect([...opened.errors, ...other.errors].filter((text) => !text.includes('409'))).toEqual([]);
  await Promise.all([opened.context.close(), other.context.close()]);
  await t.dispose();
});

test('결정을 보내지 못하고 다시 읽지도 못하면 알림으로 알리고, 고른 것과 적던 글은 남는다', async ({ browser }) => {
  const t = await seedDecisions();
  const id = await t.ask();
  const opened = await inboxPage(browser, t.lead, PHONE);
  const { page } = opened;
  await page.goto(`/decisions/${id}`);
  await page.getByText('선택지에 없는 답변을 작성합니다').click();
  await page.getByRole('textbox', { name: '직접 입력' }).fill('120일');
  await page.getByLabel('의견 (선택)').fill('적던 의견');
  await page.route('**/api/v1/decision-requests/**', (route) => route.abort());
  const submit = page.getByRole('button', { name: '입력한 내용으로 결정' });
  await submit.click();
  await expect(page.getByRole('status').filter({ hasText: /\S/ })).toBeVisible();
  await expect(submit).toBeEnabled();
  await expect(page.getByRole('textbox', { name: '직접 입력' })).toHaveValue('120일');
  await expect(page.getByLabel('의견 (선택)')).toHaveValue('적던 의견');
  // 보내기는 됐는데 다시 읽지 못하면, 서버가 돌려준 결정한 모습을 보인다.
  await page.unroute('**/api/v1/decision-requests/**');
  await page.route(`**/api/v1/decision-requests/${id}`, (route) => route.abort());
  await submit.click();
  await expect(page.getByRole('region', { name: '결정 내용' })).toContainText('120일');
  await opened.context.close();
  await t.dispose();
});

for (const width of [390, 1280]) {
  test(`${width}px 앱 알림에서 새 소식을 열어도 처리할 건수는 그대로이고 재접속하면 안 읽은 것만 남는다`, async ({ browser }) => {
    const t = await seedDecisions('만두 개발');
    const opened = await inboxPage(browser, t.lead, { viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });
    const { page } = opened;
    try {
      await page.goto(`/projects/${t.project.publicId}/dashboard`);
      const bell = page.getByRole('button', { name: /^알림/ });
      const inbox = page.getByRole('link', { name: /^내 결정함/ }).first();
      await bell.click();
      const dialog = page.getByRole('dialog', { name: /알림/ });
      await expect(dialog).toContainText('새 알림이 없습니다');
      await page.keyboard.press('Escape');
      await expect(bell).toBeFocused();

      const target = await seedTask(t.lead, t.project.publicId, { title: '초대 링크 유효 기간 변경', ownerId: t.lead.user.publicId });
      await seedRequest(t.carol, target, { priority: 'high' });
      for (const title of ['작업 결과에 화면 그림 첨부', '휴대전화에서 일정 보기', '검색 결과에 프로젝트 이름 표시', '프로젝트 참여 안내 문구 수정']) {
        await seedReview(t.carol, await seedTask(t.carol, t.project.publicId, { title, ownerId: t.carol.user.publicId }));
      }
      const decision = await t.ask();
      await page.evaluate("window.dispatchEvent(new Event('online'))");
      await expect(bell).toHaveAccessibleName('알림, 읽지 않은 6건');
      await page.reload();
      await expect(inbox).toHaveAccessibleName('내 결정함, 6건');
      await expect(bell).toContainText('6');
      await bell.click();
      const links = dialog.getByRole('link');
      await expect(links).toHaveCount(6);
      await expect(links.first()).toContainText(DECISION.question);
      await expect(links.last()).toContainText('수정 승인 대기');
      await expect(links.last()).toContainText('우선순위');
      await expect(links.last()).toBeInViewport({ ratio: 1 });
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
      for (const link of await links.all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shots(page, 'notifications');
      await links.first().focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(`${apiUrl}/decisions/${decision}`);
      await expect(page.getByRole('heading', { name: DECISION.question })).toBeVisible();
      await expect(page.getByRole('main')).toBeFocused();
      await expect(bell).toHaveAccessibleName('알림, 읽지 않은 5건');
      await expect(inbox).toHaveAccessibleName('내 결정함, 6건');
      await page.reload();
      await bell.click();
      await expect(links).toHaveCount(5);
      await expect(dialog).not.toContainText(DECISION.question);
      const review = links.filter({ hasText: '휴대전화에서 일정 보기' });
      if (width === 390) await review.tap();
      else await review.click();
      await expect(page.getByRole('heading', { name: '휴대전화에서 일정 보기', level: 1 })).toBeVisible();
      await expect(bell).toHaveAccessibleName('알림, 읽지 않은 4건');
      await expect(inbox).toHaveAccessibleName('내 결정함, 6건');
      expect(opened.errors).toEqual([]);
    } finally {
      await opened.context.close();
      await t.dispose();
    }
  });
}

test('열어 둔 결정과 같은 알림을 누르면 작성하던 의견이 남는다', async ({ browser }) => {
  const t = await seedDecisions();
  const id = await t.ask();
  const opened = await inboxPage(browser, t.lead);
  try {
    const { page } = opened;
    await page.goto(`/decisions/${id}`);
    await page.getByLabel('의견 (선택)').fill('몇 대인가요?');
    await page.getByRole('button', { name: '추가 설명 요청' }).click();
    await expect(page.getByRole('note').filter({ hasText: '추가 설명을 기다리고 있습니다' })).toBeVisible();
    await page.getByLabel('의견 (선택)').fill('작성 중인 답변');
    expect((await write(t.ai.api, `/worker/v1/decision-requests/${id}/explain`, { text: '두 대입니다.' })).status()).toBe(200);
    await page.evaluate("window.dispatchEvent(new Event('online'))");
    await page.getByRole('button', { name: /알림, 읽지 않은 1건/ }).click();
    await page.getByRole('dialog').getByRole('link').click();
    await expect(page.getByRole('button', { name: '알림', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '추가 설명' })).toContainText('두 대입니다.');
    await expect(page.getByLabel('의견 (선택)')).toHaveValue('작성 중인 답변');
  } finally {
    await opened.context.close();
    await t.dispose();
  }
});

test('마지막 쪽의 알림을 다른 탭에서 읽으면 남은 쪽으로 돌아온다', async ({ browser }) => {
  const lead = await inboxPerson('담당자');
  const opened = await inboxPage(browser, lead);
  try {
    const { page } = opened;
    let count = 51;
    let offline = false;
    await page.route('**/api/v1/notifications**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/count') && offline) return route.fulfill({ status: 503 });
      if (route.request().method() === 'POST') {
        count = 0;
        return route.fulfill({ status: 403, json: { code: 'forbidden' } });
      }
      const offset = Number(url.searchParams.get('offset'));
      const items = Array.from({ length: Math.min(50, count - offset) }, (_, i) => ({
        kind: 'review', title: `검토할 문서 ${offset + i + 1}`, id: randomUUID(), taskId: randomUUID(),
        project: '만두 개발', projectId: randomUUID(), decisionId: null, at: new Date().toISOString(),
      }));
      await route.fulfill({ json: url.pathname.endsWith('/count') ? { count } : { count, items } });
    });
    await page.goto('/');
    await page.getByRole('button', { name: /알림, 읽지 않은 51건/ }).click();
    await page.getByRole('button', { name: '다음 알림' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link')).toHaveCount(1);
    count = 50;
    await page.evaluate("window.dispatchEvent(new Event('online'))");
    await expect(dialog.getByRole('link')).toHaveCount(50);
    await expect(dialog).toHaveAccessibleName('읽지 않은 알림 50건');
    offline = true;
    const failedCount = page.waitForResponse('**/api/v1/notifications/count');
    await page.keyboard.press('Escape');
    await failedCount;
    await page.getByRole('button', { name: /알림, 읽지 않은 50건/ }).click();
    await dialog.getByRole('link').last().click();
    await expect(dialog.getByRole('link')).toHaveCount(0);
    await expect(dialog.getByText('이미 처리됐거나 더 이상 볼 수 없는 알림입니다')).toBeInViewport();
  } finally {
    await opened.context.close();
    await lead.api.dispose();
  }
});

test('업무 흐름 편집에서 순서를 바꿔도 되돌림 대상을 유지하고 모바일 변경안을 다른 사람이 승인한다', async ({ browser }, testInfo) => {
  const [lead, member] = await Promise.all([inboxPerson('팀장'), inboxPerson('담당자')]);
  const project = await addProject(owner, unique('단계 편집'), lead.user.id, { [member.user.id]: 'member' });
  const task = await seedTask(lead, project.publicId, { title: '상품 발송', ownerId: member.user.publicId });
  const path = `/projects/${project.publicId}/tasks/${task.id}`;
  const desk = await inboxPage(browser, lead);
  const phone = await inboxPage(browser, member, PHONE);
  try {
    const page = desk.page;
    await page.goto(path);
    await page.getByRole('button', { name: '단계 편집' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: '단계 편집' });
    await dialog.getByLabel('2단계 이름').fill('포장');
    await dialog.getByRole('button', { name: '작업 추가' }).click();
    await dialog.getByLabel('3단계 이름').fill('재고 확인');
    await dialog.getByRole('button', { name: '3단계 위로' }).click();
    await expect(dialog.getByLabel('2단계 이름')).toHaveValue('재고 확인');
    await expect(dialog.getByRole('combobox').locator('option:checked')).toHaveText('3. 포장');
    await dialog.getByRole('combobox').selectOption({ label: '2. 재고 확인' });
    await dialog.screenshot({ path: testInfo.outputPath('flow-editor.png') });
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('button', { name: '재고 확인: 예정' })).toBeVisible();
    await page.goto(`/projects/${project.publicId}`);
    await expect(page.getByTestId('track')).toContainText('재고 확인');
    await phone.page.goto(path);
    await phone.page.getByRole('button', { name: '시작', exact: true }).tap();
    await expect(phone.page.getByText('요건 확정 1/4', { exact: true })).toBeVisible();
    await phone.page.getByRole('button', { name: '단계 편집' }).tap();
    const editor = phone.page.getByRole('dialog');
    await expect(editor.getByLabel('1단계 이름')).toHaveCount(0);
    await editor.getByLabel('2단계 이름').fill('재고 수량 대조');
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await phone.page.screenshot({ path: testInfo.outputPath('flow-mobile.png') });
    await editor.getByRole('button', { name: '변경안 올리기' }).tap();
    await expect(editor).toHaveCount(0);
    await page.goto(path);
    await expect(page.getByText(/기존 독립 검수는 효력을 잃고/)).toBeVisible();
    await expect(page.getByRole('button', { name: '재고 확인: 예정' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('flow-proposal.png'), fullPage: true });
    await page.getByRole('button', { name: '승인하고 반영' }).click();
    await expect(page.getByRole('button', { name: '재고 수량 대조: 예정' })).toBeVisible();
    await page.getByRole('tab', { name: '수정 이력' }).click();
    await expect(page.getByRole('region', { name: '수정 이력' })).toContainText('재고 수량 대조 단계로 되돌림');
    expect([...desk.errors, ...phone.errors]).toEqual([]);
  } finally {
    await Promise.all([desk.context.close(), phone.context.close(), lead.api.dispose(), member.api.dispose()]);
  }
});

test('업무 흐름 편집으로 만든 50단계의 긴 이름은 상세에서 모두 읽고 휴대전화 폭을 넘지 않는다', async ({ browser }, testInfo) => {
  const lead = await inboxPerson('팀장');
  const project = await addProject(owner, unique('긴 흐름'), lead.user.id);
  const task = await seedTask(lead, project.publicId, { title: '출고 내역 확인' });
  const steps = Array.from({ length: 50 }, (_, i) => ({
    key: randomUUID(), label: String(i+1).padStart(2,'0') + '가'.repeat(38), shape: i===49 ? 'gate' : 'step', backTo: i===49 ? 1 : null,
  }));
  const response = await write(lead.api, `/api/v1/tasks/${task.id}/flow`, { steps }, { expectedVersion: task.version });
  expect(response.status(),await response.text()).toBe(200);
  const { page, context } = await inboxPage(browser, lead);
  try {
    await page.goto(`/projects/${project.publicId}/tasks/${task.id}`);
    const flow = page.getByRole('region', { name: '업무 흐름' });
    await expect(flow.getByRole('img')).toBeVisible();
    expect(await flow.locator('svg text').filter({ hasText: /^01가/ }).evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(92);
    await page.setViewportSize({width:390,height:844});
    const last = flow.getByRole('button', { name: new RegExp(steps[49]!.label) });
    await last.click();
    await expect(flow.getByRole('heading', {name:steps[49]!.label})).toBeVisible();
    expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
    await flow.screenshot({ path: testInfo.outputPath('flow-many.png') });
  } finally { await context.close(); await lead.api.dispose(); }
});
