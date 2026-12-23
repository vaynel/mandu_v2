import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { migratorDb, testUserPassword } from './env.js';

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
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

async function userPage(browser: Browser, username: string): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ locale: 'ko-KR' });
  const page = await context.newPage();
  const errors = watchErrors(page);
  await signIn(page, username);
  return { context, page, errors };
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
  await page.getByRole('button', { name: '취소' }).click();

  await createProject(page, name);
  const members = page.getByRole('region', { name: '구성원' });
  await expect(members.getByRole('row', { name: /앨리스 시험/ })).toContainText('소유자');
  await expect(members.getByRole('row', { name: /앨리스 시험/ })).toContainText('나');

  // 목록으로 돌아가면 방금 만든 프로젝트가 보이고, 주소로 바로 들어와도 열린다.
  await page.getByRole('link', { name: '모든 프로젝트' }).click();
  await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(name) }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('계정 코드로 초대하고, 받은 사람이 수락하면 구성원이 되며, 역할을 바꾸고 제외할 수 있다', async ({ browser }) => {
  const alice = await userPage(browser, 'alice');
  const bob = await userPage(browser, 'bob');
  await allowCreating(alice.page);
  const name = unique('초대 화면 시험');
  await createProject(alice.page, name);

  // 형식이 다른 코드는 보내기 전에 알려 준다.
  await alice.page.getByLabel('계정 코드').fill('bob@example.com');
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('alert')).toContainText('계정 코드 형식이 아닙니다');

  await alice.page.getByLabel('계정 코드').fill(await accountCode(bob.page));
  await alice.page.getByLabel('역할', { exact: true }).selectOption({ label: '열람자' });
  await alice.page.getByRole('button', { name: '초대 보내기' }).click();
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('밥 시험');
  await expect(alice.page.getByRole('region', { name: '보낸 초대' })).toContainText('열람자로 초대');

  // 받은 사람 화면
  await bob.page.reload();
  const invitation = bob.page.getByRole('region', { name: '받은 초대' }).getByRole('listitem').filter({ hasText: name });
  await expect(invitation).toContainText('앨리스 시험이 열람자로 초대');
  await invitation.getByRole('button', { name: '수락' }).click();
  await expect(bob.page.getByRole('heading', { name, level: 1 })).toBeVisible();
  // 열람자에게는 초대와 관리 기능이 보이지 않는다.
  await expect(bob.page.getByRole('button', { name: '초대 보내기' })).toHaveCount(0);
  await expect(bob.page.getByRole('button', { name: '제외' })).toHaveCount(0);

  // 소유자가 역할을 바꾼다.
  await alice.page.reload();
  await alice.page.getByLabel('밥 시험 역할').selectOption({ label: '구성원' });
  await expect(alice.page.getByRole('status')).toContainText('밥 시험의 역할을 구성원으로 바꿨습니다');
  await expect(alice.page.getByLabel('밥 시험 역할')).toHaveValue('member');

  // 제외는 한 번 더 묻고, Esc로 닫으면 아무 일도 일어나지 않는다.
  const bobRow = alice.page.getByRole('row', { name: /밥 시험/ });
  await bobRow.getByRole('button', { name: '제외' }).click();
  const dialog = alice.page.getByRole('dialog', { name: '밥 시험을 제외할까요?' });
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
  await expect(bob.page.getByRole('heading', { name, level: 1 })).toHaveCount(0);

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

  await page.getByRole('button', { name: '보관', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '보관' }).click();
  await expect(page.getByRole('note')).toContainText('보관된 프로젝트입니다');
  await expect(page.getByRole('button', { name: '초대 보내기' })).toHaveCount(0);

  await page.getByRole('button', { name: '복원' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '초대 보내기' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('언어를 영어로 바꾸면 화면 문구가 바뀌고 다시 열어도 유지된다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'carol');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');

  await page.getByRole('group', { name: '언어' }).getByRole('button', { name: 'EN' }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  // 사용자가 쓴 이름은 번역하지 않는다.
  await expect(page.getByText('캐럴 시험')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('group', { name: 'Language' }).getByRole('button', { name: '한국어' }).click();
  await expect(page.getByRole('heading', { name: '프로젝트', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('로그아웃하면 로그인 서버의 세션도 끝나 다시 계정을 묻는다', async ({ page }) => {
  await signIn(page, 'erin');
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
