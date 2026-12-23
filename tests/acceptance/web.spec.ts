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

/** 프로젝트 화면에서 구성원 탭을 연다. */
async function openMembers(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '구성원' }).click();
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
  await page.getByRole('button', { name: '취소' }).click();

  await createProject(page, name);
  // 새 프로젝트는 업무 화면으로 열린다.
  await expect(page.getByText('아직 업무가 없습니다')).toBeVisible();
  await openMembers(page);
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
  await openMembers(alice.page);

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
  await expect(invitation).toContainText('앨리스 시험 님이 열람자로 초대');
  await invitation.getByRole('button', { name: '수락' }).click();
  await expect(bob.page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await openMembers(bob.page);
  // 열람자에게는 초대와 관리 기능이 보이지 않는다.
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
  await alice.page.getByLabel('밥 시험 역할').selectOption({ label: '구성원' });
  await expect(alice.page.getByRole('status')).toContainText('밥 시험 님의 역할을 구성원으로 바꿨습니다');
  await expect(alice.page.getByLabel('밥 시험 역할')).toHaveValue('member');

  // 역할이 바뀐 뒤 화면을 새로 읽는다.
  await bob.page.reload();
  await bob.page.getByRole('navigation', { name: '프로젝트 메뉴' }).getByRole('link', { name: '업무' }).click();
  await expect(bob.page.getByRole('region', { name: '할 일' }).getByRole('article')).toContainText('소유자가 만든 업무');
  await expect(bob.page.getByRole('button', { name: '소유자가 만든 업무 상태 바꾸기' })).toHaveCount(0);
  await bob.page.getByRole('button', { name: '업무 등록' }).click();
  await bob.page.getByLabel('새 업무 제목').fill('구성원이 만든 업무');
  await bob.page.keyboard.press('Enter');
  await expect(bob.page.getByRole('button', { name: '구성원이 만든 업무 상태 바꾸기' })).toBeVisible();

  // 제외는 한 번 더 묻고, Esc로 닫으면 아무 일도 일어나지 않는다.
  const bobRow = alice.page.getByRole('row', { name: /밥 시험/ });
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
  await openMembers(page);

  await page.getByRole('button', { name: '보관', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '보관' }).click();
  await expect(page.getByRole('note')).toContainText('보관된 프로젝트입니다');
  await expect(page.getByRole('button', { name: '초대 보내기' })).toHaveCount(0);

  await page.getByRole('button', { name: '복원' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '초대 보내기' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('표시 언어는 설정에서 바꾸고, 다시 열어도 유지된다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'carol');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  // 상단에는 언어 전환이 없다.
  await expect(page.getByRole('button', { name: 'EN' })).toHaveCount(0);

  await page.getByRole('link', { name: '설정' }).click();
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
  await page.getByLabel('표시 언어').selectOption('en');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  // 사용자가 쓴 이름은 번역하지 않는다.
  await expect(page.getByText('캐럴 시험')).toBeVisible();

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Display language').selectOption('ko');
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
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

  // 책임자 없이 시작하면 이유를 알려 주고 카드는 제자리에 있다.
  await page.getByRole('button', { name: '로그인 화면 만들기 상태 바꾸기' }).click();
  await page.getByRole('menuitem', { name: '시작' }).click();
  await expect(page.getByRole('status')).toContainText('책임자를 정한 뒤에 시작할 수 있습니다');
  await expect(todo.getByRole('article')).toHaveCount(2);

  // 상세에서 책임자와 마감일을 정하고 바로 시작한다.
  await todo.getByRole('link', { name: '로그인 화면 만들기' }).click();
  await expect(page.getByRole('heading', { name: '로그인 화면 만들기', level: 2 })).toBeVisible();
  await page.getByLabel('목표', { exact: true }).fill('조직 계정으로 로그인할 수 있다');
  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await page.getByLabel('우선순위', { exact: true }).selectOption({ label: '높음' });
  await page.getByLabel('마감일', { exact: true }).fill('2020-01-02');
  await page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' }).click();
  await expect(page.getByRole('status')).toContainText('진행 중');
  await expect(page.getByLabel('목표', { exact: true })).toHaveValue('조직 계정으로 로그인할 수 있다');

  // 칸반으로 돌아오면 진행 중에 있고, 지난 마감일은 지연으로 보인다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  const active = page.getByRole('region', { name: '진행 중' });
  await expect(active.getByRole('article')).toContainText('로그인 화면 만들기');
  await expect(active.getByRole('article')).toContainText('앨리스 시험');
  await expect(active.getByRole('article')).toContainText('높음');
  await expect(active.getByRole('article')).toContainText('지연');

  // 카드 메뉴는 키보드로도 쓴다: 열고, Esc로 닫고, 다시 열어 완료를 고른다.
  const menu = page.getByRole('button', { name: '로그인 화면 만들기 상태 바꾸기' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: '완료' }).click();
  await expect(page.getByRole('region', { name: '완료' }).getByRole('article')).toContainText('로그인 화면 만들기');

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

test('하위 업무가 끝나야 상위 업무를 완료할 수 있고, 취소한 업무는 사유와 함께 다시 연다', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, 'alice');
  await allowCreating(page);
  await createProject(page, unique('하위 업무 시험'));
  await page.getByRole('button', { name: '업무 등록' }).click();
  await page.getByLabel('새 업무 제목').fill('결제 서비스 이전');
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 서비스 이전' }).click();

  const subtasks = page.getByRole('region', { name: '하위 업무' });
  await subtasks.getByLabel('새 하위 업무 제목').fill('데이터 옮기기');
  await page.keyboard.press('Enter');
  await expect(subtasks.getByRole('link', { name: /데이터 옮기기/ })).toBeVisible();

  await page.getByLabel('책임자', { exact: true }).selectOption({ label: '앨리스 시험' });
  await page.getByRole('group', { name: '상태' }).getByRole('button', { name: '시작' }).click();
  await expect(page.getByRole('group', { name: '상태' }).getByRole('button', { name: '완료' })).toBeVisible();
  await page.getByRole('group', { name: '상태' }).getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('status')).toContainText('끝나지 않은 하위 업무가 있어 완료할 수 없습니다');

  // 칸반에는 상위 업무만 카드로 나오고 하위 업무는 진행 수로 보인다. 목록에서는 상위 업무 아래에 들여 쓴다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  const parentCard = page.getByRole('region', { name: '진행 중' }).getByRole('article');
  await expect(parentCard).toContainText('하위 업무 0/1');
  await expect(page.getByRole('article').filter({ hasText: '데이터 옮기기' })).toHaveCount(0);
  await page.getByRole('navigation', { name: '보기 전환' }).getByRole('link', { name: '목록' }).click();
  await expect(page.getByRole('row').filter({ hasText: '데이터 옮기기' })).toContainText('할 일');
  await page.getByRole('link', { name: '결제 서비스 이전' }).click();

  // 취소는 사유를 받아야 한다.
  await page.getByRole('button', { name: '업무 취소' }).click();
  const dialog = page.getByRole('dialog', { name: '이 업무를 취소할까요?' });
  await dialog.getByRole('button', { name: '업무 취소' }).click();
  await expect(dialog.getByRole('alert')).toContainText('사유를 입력해 주세요');
  await dialog.getByLabel('사유').fill('이전 계획이 미뤄짐');
  await dialog.getByRole('button', { name: '업무 취소' }).click();
  await expect(page.getByRole('note')).toContainText('사유: 이전 계획이 미뤄짐');
  await expect(page.getByLabel('제목', { exact: true })).toBeDisabled();

  // 취소한 업무는 칸반에서 빠진다.
  await page.getByRole('link', { name: '업무 목록' }).click();
  await expect(page.getByRole('link', { name: '결제 서비스 이전' })).toHaveCount(0);
  await page.goBack();
  await page.getByRole('button', { name: '다시 열기' }).click();
  await page.getByRole('dialog').getByLabel('사유').fill('일정이 다시 잡힘');
  await page.getByRole('dialog').getByRole('button', { name: '다시 열기' }).click();
  await expect(page.getByLabel('제목', { exact: true })).toBeEnabled();
  await page.getByRole('link', { name: '업무 목록' }).click();
  await expect(page.getByRole('region', { name: '할 일' }).getByRole('link', { name: '결제 서비스 이전' })).toBeVisible();
  // 하위 업무가 남아 완료가 거절된 요청(400)만 콘솔에 남는다.
  expect(errors.filter((text) => !text.includes('400'))).toEqual([]);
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
