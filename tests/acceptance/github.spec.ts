import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildApp, Github, loadConfig } from '@mandu/api';
import { createPool } from '@mandu/db';
import { expect, test } from '@playwright/test';
import { apiServerEnv, appDb, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededUser, SESSION_COOKIE } from './fixtures.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const permissions = { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' };
const webDir = fileURLToPath(new URL('../../apps/web/dist', import.meta.url));
const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const unused = async (): Promise<never> => { throw new Error('Unexpected login'); };

async function team(mode: 'approved' | 'wrong' | 'disabled' = 'approved') {
  const db = createPool(migratorDb);
  const pool = createPool(appDb);
  const human = (name: string) => addSignedInUser(db, name, secret);
  const owner = await human('소유자');
  const other = await human('외부인');
  const member = await human('팀원');
  const admin = await human('팀장');
  const ai = await addSignedInAgent(db, 'Codex', secret, owner.id);
  const project = await addProject(db, '만두 개발', owner.id, { [member.id]: 'member', [admin.id]: 'admin', [ai.id]: 'member' });
  const approval = { project: project.publicId, owner: owner.publicId, ownerId: mode === 'wrong' ? other.id : owner.id,
    name: 'example/private', installation: 123, repository: 456 };
  const state = { repo: 456, base: 456, head: '6ac45d21'.repeat(5), merged: false, fail: false, revoked: false, unavailable: false,
    afterRead: async () => {}, title: '알림을 읽으면 읽지 않은 개수 갱신', unchanged: false };
  const calls: string[] = [];
  const github = new Github({ key, appId: 10, approvals: [approval] }, async (url, init) => {
    const path = new URL(String(url));
    expect(path.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('error');
    calls.push(path.pathname);
    if (path.pathname === '/app/installations/123/access_tokens') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ repository_ids: [456], permissions });
      if (state.revoked) return new Response(null, { status: 401 });
      return Response.json({ token: 'fixture-only', permissions }, { status: 201 });
    }
    expect(init?.method).toBe('GET');
    const repo = '/repos/' + approval.name;
    if (path.pathname === repo) return Response.json({ id: state.repo, full_name: approval.name });
    if (state.unchanged && new Headers(init?.headers).get('if-none-match') === '"v1"') return new Response(null, { status: 304 });
    const ok = (value: object) => Response.json(value, { headers: { etag: '"v1"' } });
    if (path.pathname.startsWith(repo + '/pulls/')) {
      await state.afterRead();
      if (state.unavailable) return new Response(null, { status: 503 });
      return ok({ html_url: 'https://invalid.test/pull/99', number: Number(path.pathname.split('/').at(-1)), title: state.title, state: state.merged ? 'closed' : 'open', merged: state.merged,
      head: { sha: state.head }, base: { repo: { id: state.base, full_name: approval.name } } });
    }
    if (path.pathname === repo + '/commits/' + state.head + '/check-runs') return ok({ total_count: 1,
      check_runs: [{ head_sha: state.head, status: 'completed', conclusion: state.fail ? 'failure' : 'success' }] });
    if (path.pathname === repo + '/commits/' + state.head + '/status') return ok({ sha: state.head, state: 'pending', total_count: 0 });
    return new Response(null, { status: 404 });
  });
  const logs: string[] = [];
  const config = loadConfig({ ...apiServerEnv, MANDU_WEB_DIR: webDir, MANDU_LOG_LEVEL: 'info' });
  const app = await buildApp({ pool, config, oidc: { start: unused, finish: unused, refresh: unused, logoutUrl: () => '/' },
    ...(mode !== 'disabled' && { github }), logStream: { write: (line) => logs.push(line) } });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  config.publicUrl = new URL(origin);
  const call = async (who: SeededUser | null, url: string, params?: object, expectedVersion = 1, operationId = randomUUID()) => {
    const headers = who === null ? {} : url.startsWith('/worker/') ? bearer(who.agentToken!) : { cookie: SESSION_COOKIE + '=' + who.sessionToken };
    return app.inject({ url, method: params ? 'POST' : 'GET', headers: { ...headers, origin },
      ...(params && { payload: { params, update: { operationId, expectedVersion } } }) });
  };
  const root = '/api/v1/projects/' + project.publicId;
  const created = await call(owner, root + '/tasks', { title: '읽지 않은 알림 개수 갱신', ownerId: ai.publicId }, 0);
  expect(created.statusCode, created.body).toBe(201);
  const task = created.json().task.id as string;
  const pulls = '/api/v1/tasks/' + task + '/pulls';
  const worker = '/worker/v1/tasks/' + task;
  const settings = root + '/github';
  const connect = async () => {
    const result = await call(owner, settings, { connect: true });
    expect(result.statusCode, result.body + logs.filter((line) => line.includes('request failed'))).toBe(200);
  };
  const saved = async () => (await db.query(`select k.version, p.version as project_version, p.state,
    (select count(*) from mandu.github_connections where project_id=p.id) as connections,
    (select jsonb_agg(x.*) from mandu.github_pulls x where x.task_id=k.id) as links
    from mandu.tasks k join mandu.projects p on p.id=k.project_id where k.public_id=$1`, [task])).rows[0]!;
  const refused = async (who: SeededUser | null, url: string, params: object | undefined, status: number, code: string, version = 1) => {
    const before = await saved();
    const response = await call(who, url, params, version);
    expect(response.statusCode, response.body).toBe(status);
    expect(response.json()).toMatchObject({ code });
    expect(response.body).not.toContain(state.title);
    expect(response.body).not.toContain(approval.name);
    expect(await saved()).toEqual(before);
  };
  const close = async () => {
    await app.close();
    await Promise.all([pool.end(), db.end()]);
  };
  return { owner, other, member, admin, ai, db, project, task, origin, settings, pulls, worker, state, logs, calls, call, connect, saved, refused, close,
    refresh: () => github.poll(pool) };
}

const url = 'https://github.com/example/private/pull/42';
const link = { number: 42, link: true };
const unlink = { ...link, link: false };

test('사람 소유자만 저장소를 연결하고 해제하며 보관 중에는 아무도 바꾸지 못한다', async () => {
  const t = await team();
  try {
    for (const connect of [true, false]) {
      const version = connect ? 1 : 2;
      expect((await t.call(t.owner, t.settings)).json()).toEqual({ available: true, name: 'example/private', connected: !connect });
      for (const person of [t.other, t.member, t.admin]) await t.refused(person, t.settings, undefined, 403, 'forbidden');
      await t.refused(t.ai, t.settings, undefined, 403, 'forbidden');
      for (const person of [null, t.other, t.member, t.admin, t.ai]) {
        const status = person === null ? 401 : person === t.ai ? 400 : 403;
        await t.refused(person, t.settings, { connect }, status, status === 401 ? 'unauthenticated' : status === 400 ? 'invalid_request' : 'forbidden', version);
      }
      await t.refused(t.ai, t.settings.replace('/api/', '/worker/'), { connect }, 404, 'invalid_request', version);
      if (connect) {
        expect(t.calls).toHaveLength(0);
        t.state.repo++;
        await t.refused(t.owner, t.settings, { connect }, 403, 'forbidden');
        t.state.repo--;
        await t.connect();
      }
    }
    await t.db.query("update mandu.projects set state='archived' where id=$1", [t.project.id]);
    for (const connect of [true, false]) await t.refused(t.owner, t.settings, { connect }, 403, 'forbidden', 2);
    for (const params of [link, unlink]) await t.refused(t.owner, t.pulls, params, 403, 'forbidden');
  } finally { await t.close(); }
});

for (const mode of ['wrong', 'disabled'] as const) {
  test(mode === 'wrong' ? '사전 승인 대상과 다른 소유자는 설치된 저장소도 연결하지 못한다' : '설정이 없어도 업무를 만들고 조회할 수 있고 GitHub 요청은 없다', async () => {
    const t = await team(mode);
    try {
      expect((await t.call(t.owner, t.settings)).json()).toEqual({ available: false, name: null, connected: false });
      await t.refused(t.owner, t.settings, { connect: true }, 403, 'forbidden');
      expect((await t.call(t.ai, t.worker)).json().task.id).toBe(t.task);
      expect((await t.call(t.owner, t.pulls)).json().pulls).toBeNull();
      expect(t.calls).toHaveLength(0);
    } finally { await t.close(); }
  });
}

test('업무를 고칠 수 없는 사람과 끝난 업무의 담당 AI는 PR을 추가하거나 뗄 수 없다', async () => {
  const t = await team();
  try {
    await t.connect();
    for (const params of [link, unlink]) {
      await t.refused(null, t.pulls, params, 401, 'unauthenticated');
      for (const person of [t.other, t.member]) await t.refused(person, t.pulls, params, 403, 'forbidden');
      await t.refused(t.ai, t.pulls, params, 400, 'invalid_request');
    }
    await t.refused(t.owner, t.pulls, { ...link, url: 'https://invalid.test' }, 400, 'invalid_request');
    await t.refused(t.owner, t.pulls, link, 409, 'version_conflict', 9);
    t.state.base++;
    await t.refused(t.owner, t.pulls, link, 400, 'invalid_request');
    t.state.base--;
    expect((await t.call(t.owner, t.pulls, link)).statusCode).toBe(200);
    await t.db.query("update mandu.tasks set status='done', closed_at=now() where public_id=$1", [t.task]);
    for (const params of [link, unlink]) {
      await t.refused(t.ai, t.worker + '/pulls', params, 403, 'forbidden', 2);
      await t.refused(t.owner, t.pulls, params, 403, 'forbidden', 2);
    }
  } finally { await t.close(); }
});

test('같은 PR은 한 건이고 최신 커밋, 검사 실패와 병합을 갱신하며 권한을 잃으면 결과를 감춘다', async () => {
  const t = await team();
  try {
    await t.connect();
    const op = randomUUID();
    const post = () => t.call(t.ai, t.worker + '/pulls', link, 1, op);
    const response = await post();
    expect(response.statusCode, response.body + t.logs.filter((line) => line.includes('request failed'))).toBe(200);
    expect((await post()).json()).toEqual({ version: 2 });
    expect((await t.call(t.owner, t.pulls, link, 2)).json()).toEqual({ version: 2 });
    expect((await t.saved()).links).toHaveLength(1);
    const read = async () => (await t.call(t.member, t.pulls)).json().pulls.items[0];
    const initial = await read();
    expect(initial).toMatchObject({ number: 42, url, checkedAt: expect.any(String), current: { title: t.state.title, state: 'open', head: t.state.head, checks: 'success' } });
    expect((await t.call(t.ai, t.worker)).json().task.pulls.items[0]).toEqual(initial);
    await t.refused(t.other, t.pulls, undefined, 403, 'forbidden');
    t.state.unchanged = true;
    t.state.title = '캐시 사용';
    await t.refresh();
    expect((await read()).current).toEqual(initial.current);
    t.state.unchanged = false;
    t.state.head = 'b'.repeat(40);
    t.state.fail = true;
    await t.refresh();
    expect((await read()).current).toMatchObject({ head: t.state.head, checks: 'failure' });
    expect((await t.saved()).links[0].head).toBe(t.state.head);
    t.state.merged = true;
    t.state.fail = false;
    await t.refresh();
    expect((await read()).current.state).toBe('merged');
    const last = (await read()).checkedAt;
    t.state.revoked = true;
    await t.refresh();
    expect(await read()).toEqual({ number: 42, url: null, current: null, checkedAt: last });
    expect((await t.call(t.owner, t.settings)).json().name).toBeNull();
    expect((await t.call(t.ai, t.worker)).json().task.pulls.items[0].current).toBeNull();
    await removeMember(t.db, t.project.id, t.member.id);
    await t.refused(t.member, t.pulls, undefined, 403, 'forbidden');
    expect((await t.call(t.ai, t.worker + '/pulls', unlink, 2)).json()).toEqual({ version: 3 });
    expect((await t.saved()).links).toBeNull();
    t.state.revoked = false;
    expect((await t.call(t.owner, t.pulls, link, 3)).statusCode).toBe(200);
    expect((await t.call(t.owner, t.settings, { connect: false }, 2)).statusCode).toBe(200);
    expect((await t.call(t.ai, t.worker)).json().task.pulls).toBeNull();
    expect((await t.saved()).links).toBeNull();
    const ops = await t.db.query('select result from mandu.operations where project_id=$1', [t.project.id]);
    expect(JSON.stringify([ops.rows, t.logs])).not.toMatch(/fixture-only|example\/private|access_tokens|Bearer |캐시 사용/);
  } finally { await t.close(); }
});

test('컴퓨터와 휴대전화의 작업 결과에서 PR을 연결하고 외부 제목을 글로 읽고 해제한다', async ({ page }, testInfo) => {
  const t = await team();
  try {
    await page.context().addCookies([{ name: SESSION_COOKIE, value: t.owner.sessionToken, url: t.origin }]);
    await page.setViewportSize({ width: 1366, height: 950 });
    await page.goto(t.origin + '/projects/' + t.project.publicId + '/settings');
    await expect(page.getByText('example/private')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('settings.png') });
    await page.getByRole('button', { name: '저장소 연결', exact: true }).click();
    await expect(page.getByText('저장소 연결됨')).toBeVisible();
    await expect(page.getByText('example/private')).toBeVisible();
    const task = t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task;
    await page.goto(task);
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await page.getByLabel('PR 번호').fill('42');
    await page.getByRole('button', { name: 'PR 연결' }).click();
    await expect(page.getByText(t.state.title)).toBeVisible();
    await page.reload();
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await expect(page.getByText(t.state.title)).toBeVisible();
    const jump = page.getByRole('link', { name: /#42/ });
    await expect(jump).toHaveAttribute('href', url);
    await expect(jump).toHaveAttribute('target', '_blank');
    await expect(jump).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(jump).toContainText(t.state.title);
    await page.context().route('**/*', (route) => {
      const target = route.request().url();
      if (target === url) return route.fulfill({ contentType: 'text/html', body: '<title>Mock PR</title>' });
      return target.startsWith(t.origin + '/') ? route.continue() : route.abort();
    });
    const popup = page.waitForEvent('popup');
    await jump.click();
    const tab = await popup;
    await expect(tab).toHaveTitle('Mock PR');
    expect(await tab.evaluate('[window.opener, document.referrer]')).toEqual([null, '']);
    await tab.close();
    for (const [name, width, height] of [['desktop', 1366, 950], ['mobile', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByText('검사 통과')).toBeVisible();
      await expect(page.getByText(/커밋 6ac45d21/)).toBeVisible();
      await expect(page.getByText(/마지막 확인/)).toBeVisible();
      await page.getByText(t.state.title).scrollIntoViewIfNeeded();
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
      await page.screenshot({ path: testInfo.outputPath(name + '.png') });
    }
    t.state.title = '<img src=x onerror=alert(1)>';
    await t.refresh();
    await page.reload();
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await expect(page.getByText(t.state.title)).toBeVisible();
    await expect(page.locator('img[src=x]')).toHaveCount(0);
    t.state.unavailable = true;
    await t.refresh();
    await page.reload();
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await expect(page.getByText(/PR을 확인하지 못했습니다/)).toBeVisible();
    await expect(page.getByText(t.state.title)).toHaveCount(0);
    await expect(page.getByText('검사 통과')).toHaveCount(0);
    await expect(page.getByText(/마지막 확인/)).toBeVisible();
    await expect(jump).toHaveAttribute('href', url);
    await expect(jump).toHaveText(/#42/);
    expect((await t.call(t.ai, t.worker)).json().task.pulls.items[0]).toMatchObject({ current: null, url });
    t.state.revoked = true;
    await t.refresh();
    await page.reload();
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await expect(page.getByText(/PR을 확인하지 못했습니다/)).toBeVisible();
    await expect(jump).toHaveCount(0);
    await page.getByRole('button', { name: '연결 해제 #42' }).click();
    await expect(page.getByText(/PR을 확인하지 못했습니다/)).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem('mandu-lang', 'en'));
    await page.reload();
    await page.getByRole('tab', { name: /result/i }).click();
    await expect(page.getByRole('button', { name: 'Link PR' })).toBeVisible();
  } finally { await t.close(); }
});

test('업무의 연결 한도에 닿으면 아직 연결하지 않은 번호를 GitHub에 보내지 않는다', async () => {
  const t = await team();
  try {
    await t.connect();
    for (let number = 1; number <= 10; number++) {
      expect((await t.call(t.owner, t.pulls, { number, link: true }, number)).statusCode).toBe(200);
    }
    const count = t.calls.length;
    await t.refused(t.owner, t.pulls, link, 400, 'invalid_request', 11);
    expect(t.calls.length).toBe(count);
  } finally { await t.close(); }
});

test('상태를 읽는 도중에 저장소를 끊으면 다음 요청을 보내지 않고 이전 응답을 버린다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.call(t.owner, t.pulls, link);
    await t.call(t.owner, t.pulls, { ...link, number: 43 }, 2);
    let stopped = 0;
    let disconnect: Promise<void> | undefined;
    t.state.afterRead = () => disconnect ??= (async () => {
      await t.call(t.owner, t.settings, { connect: false }, 2);
      stopped = t.calls.length;
    })();
    await t.refresh();
    expect(stopped).toBeGreaterThan(0);
    expect(t.calls.slice(stopped)).toEqual([]);
    expect((await t.saved()).links).toBeNull();
  } finally { await t.close(); }
});

test('AI가 만든 미배정 업무는 조회되지만 PR을 연결할 수 없다', async () => {
  const t = await team();
  try {
    await t.connect();
    const created = await t.call(t.ai, '/worker/v1/projects/' + t.project.publicId + '/tasks', { title: '미배정' }, 0);
    const path = '/worker/v1/tasks/' + created.json().task.id;
    const response = await t.call(t.ai, path);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().task.pulls.editable).toBe(false);
    await t.refused(t.ai, path + '/pulls', link, 403, 'forbidden');
    expect((await t.call(t.ai, path)).json().task.pulls.items).toEqual([]);
  } finally { await t.close(); }
});

test('새 번호를 연결하다 설치 권한 회수를 확인하면 다음 갱신을 기다리지 않고 이전 PR도 감춘다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.call(t.owner, t.pulls, link);
    t.state.revoked = true;
    await t.refused(t.owner, t.pulls, { number: 43, link: true }, 400, 'invalid_request', 2);
    expect((await t.call(t.owner, t.pulls)).json().pulls.items[0].current).toBeNull();
    expect((await t.call(t.ai, t.worker)).json().task.pulls.items[0].current).toBeNull();
  } finally { await t.close(); }
});

test('PR을 읽는 동안 소유권이 바뀌면 이전 승인으로 검사를 조회하거나 저장하지 않는다', async () => {
  const t = await team();
  try {
    await t.connect();
    let stopped = 0;
    t.state.afterRead = async () => {
      await t.db.query("update mandu.memberships set role='admin' where project_id=$1 and user_id=$2", [t.project.id, t.owner.id]);
      await t.db.query("update mandu.memberships set role='owner' where project_id=$1 and user_id=$2", [t.project.id, t.admin.id]);
      await t.db.query('update mandu.projects set owner_id=$1, version=version+1 where id=$2', [t.admin.id, t.project.id]);
      stopped = t.calls.length;
    };
    const response = await t.call(t.ai, t.worker + '/pulls', link);
    expect(stopped).toBeGreaterThan(0);
    expect(t.calls.slice(stopped)).toEqual([]);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
    expect(await t.saved()).toMatchObject({ links: null, version: '1' });
  } finally { await t.close(); }
});

test('승인과 기존 연결이 일치하지 않으면 설정이나 업무, AI 조회에 이름과 주소를 보내지 않는다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.call(t.owner, t.pulls, link);
    await t.db.query("update mandu.github_connections set fingerprint=repeat('0',64) where project_id=$1", [t.project.id]);
    expect((await t.call(t.owner, t.settings)).json()).toEqual({ available: false, connected: true, name: null });
    for (const result of [await t.call(t.member, t.pulls), await t.call(t.ai, t.worker)]) {
      expect(result.body).not.toContain('example/private');
      expect(result.body).not.toContain(t.state.title);
      const data = result.json();
      expect((data.task ?? data).pulls.items[0]).toMatchObject({ number: 42, current: null, url: null });
    }
    await t.refused(t.owner, t.pulls, unlink, 403, 'forbidden', 2);
  } finally { await t.close(); }
});

test('끝난 업무는 정기 조회를 줄이고 다시 연 업무와 새로 연결한 PR은 바로 확인한다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.call(t.owner, t.pulls, link);
    await t.db.query("update mandu.tasks set status='done', closed_at=now() where public_id=$1", [t.task]);
    const count = () => t.calls.filter((path) => path.endsWith('/pulls/42')).length;
    await t.refresh();
    expect(count()).toBe(1);
    await t.db.query("update mandu.tasks set status='todo', closed_at=null where public_id=$1", [t.task]);
    await t.refresh();
    expect(count()).toBe(2);
    await t.call(t.owner, t.pulls, unlink, 2);
    await t.call(t.owner, t.pulls, link, 3);
    expect(count()).toBe(3);
  } finally { await t.close(); }
});

test('연결한 PR이 없어도 접근 회수를 감지하고 다시 확인할 때까지 설정 이름을 감춘다', async () => {
  const t = await team();
  try {
    await t.connect();
    t.state.revoked = true;
    await t.refresh();
    expect((await t.call(t.owner, t.settings)).json().name).toBeNull();
    t.state.revoked = false;
    await t.refresh();
    expect((await t.call(t.owner, t.settings)).json().name).toBe('example/private');
  } finally { await t.close(); }
});

test('PR의 대상 저장소가 달라지면 기존 연결의 주소와 설정 이름도 감춘다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.call(t.owner, t.pulls, link);
    t.state.base++;
    await t.refresh();
    expect((await t.call(t.owner, t.settings)).json().name).toBeNull();
    expect((await t.call(t.member, t.pulls)).json().pulls.items[0]).toMatchObject({ current: null, url: null });
  } finally { await t.close(); }
});

test('접근이 회수된 저장소를 해제해도 설정에 이름이 다시 나타나지 않는다', async () => {
  const t = await team();
  try {
    await t.connect();
    t.state.revoked = true;
    await t.refresh();
    expect((await t.call(t.owner, t.settings, { connect: false }, 2)).statusCode).toBe(200);
    expect((await t.call(t.owner, t.settings)).json().name).toBeNull();
  } finally { await t.close(); }
});
