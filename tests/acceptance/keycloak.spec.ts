import { expect, test } from '@playwright/test';
import { issuerUrl, testAdminPassword, testUserPassword } from './env.js';
import { createHarness, expectError, write } from './http.js';

// 시험 전용 영역에서만 전용 계정 둘을 관리한다. 관리자 자격은 API 서버로 넘기지 않는다.
async function testAdmin() {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/realms\/mandu-test$/.test(issuerUrl)) throw new Error('시험 영역이 아님');
  const origin = new URL(issuerUrl).origin;
  const auth = await fetch(origin + '/realms/master/protocol/openid-connect/token', {
    method: 'POST', redirect: 'error',
    body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username: 'admin', password: testAdminPassword }),
  });
  expect(auth.status).toBe(200);
  const token = (await auth.json() as { access_token: string }).access_token;
  return async (path: string, method = 'GET', data?: object) => {
    const response = await fetch(origin + '/admin/realms/mandu-test/users' + path, {
      method, redirect: 'error',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    expect(response.ok, '시험용 Keycloak ' + method + ' ' + response.status).toBe(true);
    return response;
  };
}

async function testAccount(admin: Awaited<ReturnType<typeof testAdmin>>, username: string) {
  const lookup = async () => (await (await admin('?exact=true&username=' + username)).json() as { id: string }[])[0];
  if (!(await lookup())) {
    await admin('', 'POST', {
      username, enabled: true, firstName: 'Session', lastName: 'Test', email: username + '@example.test', emailVerified: true,
      credentials: [{ type: 'password', value: testUserPassword, temporary: false }],
    });
  }
  const path = '/' + (await lookup())!.id;
  await admin(path, 'PUT', { enabled: true });
  return path;
}

test('Keycloak에서 끈 계정과 끝낸 세션은 5분 안에 차단되고 다른 사람은 계속 쓴다', async ({ page }) => {
  test.setTimeout(150_000);
  const admin = await testAdmin();
  const disabled = await testAccount(admin, 'au6-disabled');
  const ended = await testAccount(admin, 'au6-ended');
  const harness = createHarness();
  try {
    const first = await harness.login('au6-disabled');
    const second = await harness.login('au6-ended');
    const other = await harness.login('alice');
    await page.context().addCookies((await first.context.storageState()).cookies);
    await page.goto('/');
    await expect(page.getByRole('link', { name: '조직 계정으로 로그인' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '프로젝트', level: 1 })).toBeVisible();
    const start = Date.now();
    await admin(disabled, 'PUT', { enabled: false });
    await admin(ended + '/logout', 'POST');
    await expect(page.getByRole('link', { name: '조직 계정으로 로그인' })).toBeVisible({ timeout: 110_000 });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: '조직 계정으로 로그인' })).toBeFocused();
    for (const { context, userId } of [first, second]) {
      await expectError(await context.get('/api/v1/me'), 401, 'unauthenticated');
      await expectError(await write(context, '/api/v1/projects', { name: '차단 확인', timeZone: 'Asia/Seoul' }), 401, 'unauthenticated');
      const created = await harness.owner.query('select 1 from mandu.projects where owner_id = $1 and name = $2', [userId, '차단 확인']);
      expect(created.rows).toEqual([]);
    }
    expect(Date.now() - start).toBeLessThan(300_000);
    const responses = await Promise.all(Array.from({ length: 5 }, () => other.context.get('/api/v1/me')));
    for (const response of responses) expect(response.status()).toBe(200);
  } finally {
    try {
      await (await testAdmin())(disabled, 'PUT', { enabled: true });
    } finally {
      await harness.dispose();
    }
  }
});
