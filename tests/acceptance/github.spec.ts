import { fork } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { buildApp, Github, loadConfig } from '@mandu/api';
import { createPool } from '@mandu/db';
import { expect, test } from '@playwright/test';
import { apiServerEnv, appDb, migratorDb } from './env.js';
import { addAgentToken, addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededUser, SESSION_COOKIE } from './fixtures.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const permissions = { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' };
const webDir = fileURLToPath(new URL('../../apps/web/dist', import.meta.url));
const secret = apiServerEnv.MANDU_SESSION_SECRET!;
const unused = async (): Promise<never> => { throw new Error('Unexpected login'); };

async function team(mode: 'approved' | 'wrong' | 'disabled' | 'creation' = 'approved') {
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
    createPulls: mode === 'creation', name: 'example/private', installation: 123, repository: 456 };
  const state = { repo: 456, base: 456, head: '6ac45d21'.repeat(5), merged: false, checkError: 0, fail: false, revoked: false, unavailable: false,
    afterRead: async () => {}, title: '알림을 읽으면 읽지 않은 개수 갱신', unchanged: false };
  const creation = {
    grant: true, issue: true, open: false, fork: false, closed: false, merged: false, number: 43,
    response: null as Response | null, closedFailure: false, closedAt: '', writes: [] as Array<Record<string, string>>, searches: [] as string[],
    beforeSend: async () => {}, afterSend: async () => {}, afterSearch: async () => {},
  };
  const calls: string[] = [];
  const github = new Github({ key, appId: 10, approvals: [approval] }, async (url, init) => {
    const path = new URL(String(url));
    expect(path.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('error');
    calls.push(path.pathname);
    const repo = '/repos/' + approval.name;
    const identity = { id: state.repo, full_name: approval.name };
    const auth = new Headers(init?.headers).get('authorization');
    if (path.pathname === '/app/installations/123') {
      expect(init?.method).toBe('GET');
      return Response.json({ id: 123, app_id: 10, permissions: { pull_requests: creation.grant ? 'write' : 'read' } });
    }
    if (path.pathname === '/app/installations/123/access_tokens') {
      const rights = { pull_requests: 'write' };
      if (JSON.parse(String(init?.body)).permissions.pull_requests === 'write') {
        expect(JSON.parse(String(init?.body))).toEqual({ repository_ids: [456], permissions: rights });
        await creation.beforeSend();
        if (!creation.issue) return new Response(null, { status: 403 });
        return Response.json({ token: 'write-only', permissions: { ...rights, metadata: 'read' }, repositories: [identity] }, { status: 201 });
      }
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ repository_ids: [456], permissions });
      if (state.revoked) return new Response(null, { status: 401 });
      return Response.json({ token: 'fixture-only', permissions }, { status: 201 });
    }
    const open = (ref: string) => ({ number: creation.number, state: 'open', base: { ref: 'main', repo: identity },
      head: { ref, repo: creation.fork ? { ...identity, id: 987 } : identity, sha: state.head } });
    if (path.pathname === repo + '/pulls' && init?.method === 'POST') {
      const input = JSON.parse(String(init.body));
      creation.writes.push(input);
      expect(auth).toBe('Bearer write-only');
      await creation.afterSend();
      if (creation.response) return creation.response;
      creation.open = true;
      return Response.json(open(input.head), { status: 201 });
    }
    expect(init?.method).toBe('GET');
    expect(auth).toBe('Bearer fixture-only');
    if (path.pathname === repo) return Response.json({ ...identity, default_branch: 'main' });
    if (path.pathname === repo + '/pulls') {
      creation.searches.push(path.search);
      if (path.searchParams.get('state') === 'closed') {
        return Response.json(creation.closed ? [{ ...open(path.searchParams.get('head')!.slice('example:'.length)),
          state: 'closed', created_at: creation.closedAt }] : []);
      }
      if (path.searchParams.get('state') === 'all') {
        if (creation.closedFailure) return new Response(null, { status: 503 });
        return Response.json(creation.closed || creation.open ? [{ ...open(path.searchParams.get('head')!.slice('example:'.length)), state: 'closed' }] : []);
      }
      const existing = creation.open ? [open(path.searchParams.get('head')!.slice('example:'.length))] : [];
      await creation.afterSearch();
      return Response.json(existing);
    }
    if (path.pathname === repo + '/pulls/43' && mode === 'creation' && creation.closed) {
      return Response.json({ ...open(creation.writes[0]!.head!), number: 43, state: 'closed', merged: creation.merged });
    }
    if (state.unchanged && new Headers(init?.headers).get('if-none-match') === '"v1"') return new Response(null, { status: 304 });
    const ok = (value: object) => Response.json(value, { headers: { etag: '"v1"' } });
    if (path.pathname.startsWith(repo + '/pulls/')) {
      await state.afterRead();
      if (state.unavailable) return new Response(null, { status: 503 });
      return ok({ html_url: 'https://invalid.test/pull/99', number: Number(path.pathname.split('/').at(-1)), title: state.title, state: state.merged ? 'closed' : 'open', merged: state.merged,
      head: { sha: state.head }, base: { repo: { id: state.base, full_name: approval.name } } });
    }
    if (state.checkError && path.pathname.endsWith('/check-runs')) return new Response(null, { status: state.checkError });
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
  const call = async (who: SeededUser | null, url: string, params?: object, expectedVersion = 1, operationId = randomUUID(), patch = false) => {
    const headers = who === null ? {} : url.startsWith('/worker/') ? bearer(who.agentToken!) : { cookie: SESSION_COOKIE + '=' + who.sessionToken };
    return app.inject({ url, method: patch ? 'PATCH' : params ? 'POST' : 'GET', headers: { ...headers, origin },
      ...(params && { payload: { params, update: { operationId, expectedVersion } } }) });
  };
  const linkSession = async (who: SeededUser, taskId: string) => {
    const result = await app.inject({ url:'/worker/v1/agent-signals', method:'POST', headers:bearer(who.agentToken!),
      payload:{ session: Buffer.from(randomUUID().replaceAll('-', ''), 'ascii').toString('base64url'),
        tool:'claude-code', signal:'link', at:new Date().toISOString(), taskId } });
    expect(result.statusCode,result.body).toBe(200);
    return result.json().taskId;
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
    (select create_pulls from mandu.github_connections where project_id=p.id) as enabled,
    (select jsonb_agg(r.*) from mandu.pull_requests r where r.task_id=k.id) as requests,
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
    // 화면을 닫을 때 전송 중이던 요청이 있어도 이 시험 전용 서버가 종료되도록 한다.
    app.server.closeAllConnections();
    await app.close();
    await Promise.all([pool.end(), db.end()]);
  };
  return { owner, other, member, admin, ai, db, project, task, origin, settings, pulls, worker, state, logs, calls, call, linkSession, connect, saved, refused, close, creation, approval,
    refresh: () => github.poll(pool) };
}

const url = 'https://github.com/example/private/pull/42';
const link = { number: 42, link: true };
const unlink = { ...link, link: false };

test('검수 화면에서 보내던 요청이 끝나지 않아도 시험 서버가 연결을 닫는다', async () => {
  const t = await team();
  const target = new URL(t.origin);
  const socket = createConnection(Number(target.port), target.hostname);
  let closing: Promise<void> | undefined;
  try {
    // 서버가 요청을 받은 것을 확인한 뒤 본문을 보내지 않고 화면 시험을 끝낸다.
    socket.write(`POST ${t.settings} HTTP/1.1\r\nHost: ${target.host}\r\nOrigin: ${t.origin}\r\n`
      + 'Content-Type: application/json\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n');
    const [response] = await once(socket, 'data');
    expect(response.toString()).toContain('100 Continue');
    closing = t.close();
    await expect.poll(() => socket.destroyed).toBe(true);
  } finally {
    socket.destroy();
    await (closing ?? t.close());
  }
});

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

const criteria = '1. 알림을 읽으면 개수가 줄어든다\n2. 다른 사람의 개수는 그대로다';
const opinion = '두 계정으로 확인했습니다. 읽은 사람의 개수만 줄었습니다.';
const inspect = (head: string, numbers = [42]) => ({ heads: numbers.map((number) => ({ number, head })), results: ['pass','pass'], verdict: 'pass', opinion });

async function reviewTeam(required = false, result = '', mode: 'managed' | 'solo' | 'default' = 'default') {
  const t = await team();
  const manager = await addSignedInAgent(t.db, 'Claude', secret, t.admin.id);
  await t.db.query("insert into mandu.memberships(project_id,user_id,role) values($1,$2,'member')", [t.project.id, manager.id]);
  await t.connect();
  const created = await t.call(manager, '/worker/v1/projects/' + t.project.publicId + '/tasks',
    { title: '알림 개수 갱신', criteria, result, ownerId: mode === 'managed' ? t.member.publicId : t.ai.publicId }, 0);
  expect(created.statusCode,created.body).toBe(201);
  const task = created.json().task.id;
  const path = '/api/v1/tasks/' + task;
  const urlOf = (who: SeededUser | null) => who?.agentToken ? path.replace('/api/', '/worker/') : path;
  let version = 1;
  async function change(who: SeededUser | null, params: object, status = 200, reason?: string, versionOf = version) {
    const saved = async () => (await t.db.query(`select k.version,k.status,k.step_position,k.revision,
      (select count(*) from mandu.inspections i where i.task_id=k.id) as inspections
      from mandu.tasks k where public_id=$1`, [task])).rows[0];
    const before = await saved();
    const response = await t.call(who,urlOf(who),params,versionOf,randomUUID(),true);
    expect(response.statusCode, response.body.slice(0,500) + t.logs.filter((line) => line.includes('request failed'))).toBe(status);
    if (status === 200) version = response.json().task.version;
    else {
      expect(response.json().code).toBe(({400:'invalid_request',401:'unauthenticated',403:'forbidden',409:'version_conflict'} as Record<number,string>)[status]);
      if (reason) expect(response.json().message).toBe(reason);
      expect(await saved()).toEqual(before);
    }
    return response.json().task;
  }
  async function attach(number: number, link = true) {
    const result = await t.call(worker,urlOf(worker)+'/pulls',{number,link},version);
    expect(result.statusCode,result.body).toBe(200);
    version = result.json().version;
  }
  const history = async (who: SeededUser = manager) => (await t.call(who,urlOf(who)+'/inspections')).json();
  const worker = mode === 'solo' ? t.owner : t.ai;
  if (mode === 'managed') {
    await change(manager,{goal:'읽은 알림 제외', ownerId:manager.publicId});
    // 훅은 등록자가 쓰는 두 도구 모두 연결 신호를 보낸다. 서버는 작업 중인 책임자만 연결한다.
    expect(await t.linkSession(manager,task)).toBeNull();
    const recorded = await t.call(manager,urlOf(manager)+'/agent-decisions',{content:'두 계정으로 검증',reason:'알림 분리 확인'},0);
    expect(recorded.statusCode,recorded.body).toBe(201);
    expect(await t.linkSession(manager,task)).toBeNull();
    await change(t.owner,{priority:'high',ownerId:t.ai.publicId});
  }
  if (mode === 'solo') await change(t.owner,{ownerId:t.owner.publicId});
  if (required) await change(t.owner,{reviewRequired:true});
  await change(worker,{status:'active'});
  if (mode === 'managed') expect(await t.linkSession(t.ai,task)).toBe(task);
  await change(worker,{step:'next',result:'읽은 알림을 뺀 개수를 표시합니다.'});
  if (required) await change(worker,{step:'next'});
  await attach(42);
  async function lifecycle(verb: 'cancel' | 'reopen') {
    const response = await t.call(t.owner,path+'/'+verb,{reason:'흐름 변경'},version);
    expect(response.statusCode,response.body).toBe(200);
    version=response.json().task.version;
  }
  return { ...t, manager, task, path, change, attach, history, lifecycle, current: () => version };
}

test('관리 AI 등록부터 작업 중 검수와 수정, 병합 뒤 사람 승인까지 검수 이력만 남고 GitHub 쓰기는 없다', async ({page}) => {
  const t = await reviewTeam(false,'','managed');
  try {
    const initial = inspect(t.state.head);
    await t.change(t.manager,{inspection:{ ...initial, results:['pass','changes'], verdict:'changes', opinion:'다른 사람의 개수도 확인해 주세요.' }});
    await t.change(t.ai,{result:'다른 계정의 개수가 유지되는 것을 확인했습니다.'});
    await t.change(t.manager,{inspection:initial});
    const context = (await t.call(t.manager,t.path.replace('/api/', '/worker/'))).json().task;
    expect(context.inspections.items).toMatchObject([{ creator:true, opinion, verdict:'pass', reason:null, heads:initial.heads, revision:2,
      results:initial.results, by:{id:t.manager.publicId,kind:'agent'} }, {verdict:'changes',reason:'superseded'}]);
    t.state.merged = true;
    await t.change(t.ai,{step:'next'});
    await t.change(t.manager,{step:'next'},400,'task.gate_by_other');
    const count = t.calls.length;
    await page.context().addCookies([{name:SESSION_COOKIE,value:t.owner.sessionToken,url:t.origin}]);
    await page.goto(t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task);
    await page.getByRole('button',{name:'통과하고 완료',exact:true}).click();
    await expect(page.getByRole('button',{name:/리뷰.*끝남/})).toBeVisible();
    expect((await t.call(t.owner,t.path)).json().task.status).toBe('done');
    expect(t.calls.slice(count).filter((p) => p.endsWith('/pulls/42'))).toHaveLength(1);
    expect(t.calls.join(' ')).not.toMatch(/\/merge|deploy/);
    expect((await t.history()).total).toBe(2);
    await t.change(t.ai,{inspection:initial},403);
  } finally { await page.close(); await t.close(); }
});

test('로그인하지 않은 사람, 외부인, 작업자, 보관한 프로젝트와 다른 서버의 이전 책임자는 검수를 통과시키지 못한다', async () => {
  const t = await reviewTeam();
  try {
    const inspection = inspect(t.state.head);
    await t.change(null,{inspection},401);
    await t.change(t.other,{inspection},403);
    await t.change(t.ai,{inspection},400,'inspection.self');
    await t.change(t.owner,{ownerId:t.member.publicId});
    await t.change(t.member,{inspection},400,'inspection.self');
    await t.change(t.owner,{ownerId:t.admin.publicId});
    await t.change(t.member,{inspection},400,'inspection.self');
    await t.change({...t.ai,agentToken:await addAgentToken(t.db,t.ai.id,'second')},{inspection},400,'inspection.self');
    await t.change(t.owner,{inspection});
    await t.db.query("update mandu.projects set state='archived' where id=$1",[t.project.id]);
    await t.change(t.manager,{inspection},403);
    expect((await t.history()).total).toBe(1);
  } finally { await t.close(); }
});

test('병합된 여러 PR도 즉시 대조하고 변경이 되돌아와도 다시 검수하며 양쪽에 알린다', async () => {
  const t = await reviewTeam();
  try {
    const initial = inspect(t.state.head);
    await t.change(t.manager,{inspection:initial});
    await t.attach(43);
    expect((await t.history()).items[0].reason).toBe('linked');
    await t.change(t.manager,{inspection:initial},400,'inspection.changed');
    const inspection = inspect(t.state.head,[42,43]);
    await t.change(t.manager,{inspection:{ ...inspection,results:['pass'] }},400,'inspection.invalid');
    await t.change(t.manager,{inspection:{ ...inspection,results:['pass','changes'] }},400,'inspection.invalid');
    await t.change(t.manager,{inspection});
    await t.attach(43,false);
    expect((await t.history()).items[0].reason).toBe('unlinked');
    await t.change(t.manager,{inspection:initial});
    await t.change(t.ai,{goal:'목표 추가'});
    expect((await t.history()).items[0].reason).toBe('goal');
    await t.change(t.manager,{inspection:initial});
    await t.change(t.ai,{criteria:criteria+' 변경'});
    expect((await t.history()).items[0].reason).toBe('criteria');
    t.state.merged = true;
    await t.refresh();
    t.state.head = 'b'.repeat(40);
    await t.change(t.manager,{inspection:initial},400,'inspection.changed');
    await t.change(t.manager,{inspection:inspect(t.state.head)});
    await t.change(t.ai,{step:'next'});
    t.state.head = 'c'.repeat(40);
    await t.change(t.owner,{step:'next'},400,'inspection.required');
    expect((await t.history()).items[0].reason).toBe('commit');
    for (const who of [t.owner,t.admin]) {
      expect((await t.call(who,'/api/v1/notifications')).json().items).toContainEqual(expect.objectContaining({taskId:t.task,kind:'reinspect'}));
    }
    t.state.head = 'b'.repeat(40);
    await t.change(t.owner,{step:'next'},400,'inspection.required');
    expect((await t.change(t.member,{step:'next',inspection:inspect(t.state.head)})).status).toBe('done');
  } finally { await t.close(); }
});

test('최신 상태를 모르면 이전 검수를 쓰지 않고 사람만 이유와 함께 예외를 남긴다', async () => {
  const t = await reviewTeam();
  try {
    const inspection = inspect(t.state.head);
    await t.change(t.manager,{inspection});
    await t.change(t.ai,{step:'next'});
    const skip = {step:'next',exceptionReason:'GitHub 점검 중 별도 확인'};
    await t.change(t.owner,skip,400,'inspection.required');
    t.state.unavailable = true;
    await t.change(t.manager,skip,400);
    await t.change(t.owner,{step:'next'},400,'inspection.unavailable');
    expect((await t.history()).items[0].reason).toBe('unavailable');
    await t.change(t.owner,{...skip,exceptionReason:'  '},400);
    await t.change(t.member,{inspection},400,'inspection.unavailable');
    expect((await t.change(t.owner,skip)).status).toBe('done');
    expect((await t.history()).items).toMatchObject([{verdict:'exception',opinion:skip.exceptionReason,by:{id:t.owner.publicId},heads:[]},{reason:'exception'}]);
  } finally { await t.close(); }
});

test('리뷰 필수 업무는 문서 리뷰와 최종 승인에서도 최신 검수와 기존 권한을 모두 확인한다', async () => {
  const t = await reviewTeam(true);
  try {
    await t.change(t.ai,{step:'next'});
    await t.change(t.manager,{inspection:inspect(t.state.head)});
    await t.change(t.manager,{step:'next'},400,'task.gate_by_person');
    await t.change(t.member,{step:'next'});
    await t.change(t.ai,{step:'next'});
    await t.change(t.member,{step:'next'});
    await t.change(t.member,{step:'next',inspection:inspect(t.state.head)},400,'task.approve_by_owner');
    await t.change(t.member,{step:'next'},400,'task.approve_by_owner');
    t.state.head='e'.repeat(40);
    await t.change(t.owner,{step:'next'},400,'inspection.required');
    await t.change(t.member,{inspection:inspect(t.state.head)});
    expect((await t.change(t.owner,{step:'next'})).status).toBe('done');
  } finally { await t.close(); }
});

test('작업 결과에서 검수자와 항목별 결과를 읽고 이전 판단을 펼친 뒤 한 번에 검수하고 통과한다', async ({page}, testInfo) => {
  const t = await reviewTeam();
  try {
    const inspection = inspect(t.state.head);
    await t.change(t.manager,{ inspection: { ...inspection, verdict:'changes', results:['pass','changes'], opinion:'두 번째 계정으로도 확인해 주세요.' } });
    await t.change(t.manager,{ inspection });
    await t.change(t.ai,{step:'next'});
    await page.context().addCookies([{name:SESSION_COOKIE,value:t.member.sessionToken,url:t.origin}]);
    await page.goto(t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task);
    for (const [name,width,height] of [['desktop',1366,1080],['mobile',390,800]] as const) {
      await page.setViewportSize({width,height});
      const panel = page.getByRole('region',{name:'독립 검수'});
      await expect(panel.getByText('업무 등록자')).toBeVisible();
      await expect(panel.getByText('유효한 검수')).toBeVisible();
      await panel.getByRole('button',{name:'자세히'}).click();
      await expect(panel.getByText(inspection.heads[0]!.head,{exact:false})).toBeVisible();
      await expect(panel.getByText(criteria.split('\n')[1]!)).toBeVisible();
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
      if (name === 'mobile') await panel.evaluate((element) => element.scrollIntoView({block:'center'}));
      else await page.evaluate('window.scrollTo(0, 0)');
      await page.screenshot({path:testInfo.outputPath('inspection-'+name+'.png')});
      await panel.getByRole('button',{name:'접기'}).click();
      await panel.getByRole('button',{name:'이전 검수 1건'}).click();
      await expect(panel.getByText('수정 필요')).toBeVisible();
      await panel.getByRole('button',{name:'이전 검수 1건'}).click();
    }
    await page.evaluate(() => localStorage.setItem('mandu-lang','en'));
    await page.reload();
    await page.getByRole('button',{name:'Record inspection'}).click();
    for (const line of criteria.split('\n')) await page.getByLabel(line).selectOption('pass');
    await page.getByLabel('Verdict').selectOption('pass');
    await page.getByLabel('Overall comment').fill('Checked both accounts');
    await page.getByRole('button',{name:'Record and advance'}).click();
    await expect(page.getByRole('button',{name:'Review (decision step): Finished'})).toBeVisible();
    expect((await t.call(t.member,t.path)).json().task.status).toBe('done');
    expect((await t.history()).items[0].by.id).toBe(t.member.publicId);
  } finally { await page.close(); await t.close(); }
});

test('GitHub를 설정하지 않았거나 PR이 없으면 추가 검수 없이 원래 단계를 통과한다', async () => {
  for (const mode of ['approved','disabled'] as const) {
    const t = await team(mode);
    try {
      if (mode === 'approved') await t.connect();
      for (const [i,params] of [{status:'active',result:'작업 결과'},{step:'next'},{step:'next'},{step:'next'}].entries()) {
        const res = await t.call(t.owner,t.pulls.slice(0,-6),params,i+1,randomUUID(),true);
        expect(res.statusCode,res.body).toBe(200);
        if (i===3) expect(res.json().task.status).toBe('done');
      }
    } finally { await t.close(); }
  }
});

test('등록과 함께 결과를 쓴 계정은 결과가 바뀌어도 독립 검수를 통과시킬 수 없다', async () => {
  const t = await reviewTeam(false,'내가 작성한 결과');
  try {
    await t.change(t.manager,{inspection:inspect(t.state.head)},400,'inspection.self');
  } finally { await t.close(); }
});

test('이전 연결의 검수는 저장소를 다시 연결해도 양쪽에서 커밋을 감춘다', async () => {
  const t = await reviewTeam();
  try {
    await t.change(t.manager,{inspection:inspect(t.state.head)});
    expect((await t.call(t.owner,t.settings,{connect:false},2)).statusCode).toBe(200);
    expect((await t.call(t.owner,t.settings,{connect:true},3)).statusCode).toBe(200);
    await t.attach(43);
    for (const who of [t.manager,t.owner]) expect((await t.history(who)).items[0]).toMatchObject({reason:'unlinked',heads:[]});
  } finally { await t.close(); }
});

test('눈에 보이지 않는 검수 의견과 예외 사유는 기록하지 않는다', async () => {
  const t = await reviewTeam();
  try {
    const hidden = '\u200b\u2060';
    await t.change(t.manager,{inspection:{...inspect(t.state.head),opinion:hidden}},400,'inspection.invalid');
    await t.change(t.ai,{step:'next'});
    t.state.unavailable = true;
    await t.change(t.owner,{step:'next',exceptionReason:hidden},400,'inspection.unavailable');
  } finally { await t.close(); }
});

for (const checkError of [401,403,503]) for (const periodic of [false,true]) test((periodic ? '주기' : '승인')+' 조회에서 커밋 확인 뒤 검사 조회만 실패해도 이전 검수를 무효화한다 '+checkError, async () => {
  const t = await reviewTeam();
  try {
    const first = t.state.head;
    await t.change(t.manager,{inspection:inspect(first)});
    await t.change(t.ai,{step:'next'});
    t.state.head='f'.repeat(40);
    t.state.checkError=checkError;
    if (periodic) await t.refresh();
    else await t.change(t.owner,{step:'next'},400,'inspection.unavailable');
    expect((await t.history()).items[0].reason).toBe('commit');
    if (checkError === 401 || checkError === 403) expect((await t.history()).items[0].heads).toEqual([]);
    t.state.checkError=0;
    t.state.head=first;
    // 403 뒤에는 설치별 재시도 대기 시간 동안 다시 조회하지 않는다.
    const now = Date.now;
    try {
      if (checkError === 403) {
        const count = t.calls.length;
        await t.change(t.owner,{step:'next'},400,'inspection.unavailable');
        expect(t.calls).toHaveLength(count);
        Date.now = () => now() + 121_000;
      }
      await t.change(t.owner,{step:'next'},400,'inspection.required');
    } finally { Date.now = now; }
  } finally { await t.close(); }
});

test('섞인 목록의 완료 조건도 빠짐없이 검수하고 조회 중 목표가 바뀌면 기록하지 않는다', async () => {
  const t = await reviewTeam();
  try {
    const body = criteria+'\n다른 화면도 확인';
    await t.change(t.ai,{criteria:body});
    expect((await t.history()).criteria).toEqual(body.split('\n'));
    await t.change(t.manager,{inspection:inspect(t.state.head)},400,'inspection.invalid');
    t.state.afterRead=async () => { await t.change(t.ai,{goal:'다시 확인'}); };
    const response=await t.call(t.member,t.path,{inspection:{ ...inspect(t.state.head), results:['pass','pass','pass'] }},t.current(),randomUUID(),true);
    expect(response.statusCode).toBe(409);
    expect((await t.history()).total).toBe(0);
  } finally { await t.close(); }
});

test('세션 연결만 남은 등록자는 검수할 수 있고 진행 기록을 남기면 서버를 바꿔도 통과하지 못한다', async () => {
  const t = await reviewTeam();
  try {
    await t.db.query(`insert into mandu.agent_work(task_id,user_id,device_id,tool,session_key,resumed,state,signal_at,ended_at,end_reason)
      select k.id,d.user_id,d.id,'claude-code',$3,false,'ended',now(),now(),'session'
      from mandu.tasks k, mandu.agent_devices d where k.public_id=$1 and d.user_id=$2`,[t.task,t.manager.id,Buffer.alloc(32)]);
    const another = {...t.manager,agentToken:await addAgentToken(t.db,t.manager.id,'second')};
    await t.change(another,{inspection:inspect(t.state.head)});
    await t.db.query(`insert into mandu.task_progress(task_id,written_by,done,remaining,next)
      select id,$2,'작업','','' from mandu.tasks where public_id=$1`,[t.task,t.manager.id]);
    expect((await t.history()).items[0].reason).toBe('participated');
    await t.change(t.manager,{inspection:inspect(t.state.head)},400,'inspection.self');
  } finally { await t.close(); }
});

test('이미 리뷰 중인 PR 업무는 현재 단계에서 검수하고 설정이 없는 서버는 기존 승인 경로를 쓴다', async () => {
  const t = await reviewTeam();
  const pool = createPool(appDb);
  const config = loadConfig({ ...apiServerEnv, MANDU_WEB_DIR: webDir });
  config.publicUrl = new URL(t.origin);
  const disabled = await buildApp({ pool, config, oidc: { start: unused, finish: unused, refresh: unused, logoutUrl: () => '/' } });
  try {
    await t.change(t.ai,{step:'next'});
    await t.change(t.owner,{step:'next'},400,'inspection.required');
    expect((await t.call(t.other,t.path+'/inspections')).statusCode).toBe(403);
    await t.change(t.manager,{step:'next',inspection:inspect(t.state.head)},400,'task.gate_by_other');
    const result = await disabled.inject({ method:'PATCH',url:t.path,
      headers:{ cookie: SESSION_COOKIE+'='+t.owner.sessionToken, origin: t.origin },
      payload:{ params:{step:'next'},update:{expectedVersion:t.current(),operationId:randomUUID()} } });
    expect(result.statusCode,result.body).toBe(200);
    expect(result.json().task.status).toBe('done');
    expect((await t.history()).total).toBe(0);
  } finally { await disabled.close(); await pool.end(); await t.close(); }
});

test('작업 참여와 관리 이력 각각을 구분하고 관리만 한 검수자의 통과는 유지한다', async () => {
  const t = await reviewTeam();
  try {
    const from = {from:'이전',to:'이후'};
    const step = (a: string, b: string) => ({step:{from:{key:a},to:{key:b}}});
    const work = [
      ['결과',{result:from}], ['그림 추가',{file:{from:null,to:'사진'}}], ['그림 삭제',{file:{from:'사진',to:null}}],
      ['PR 연결',{pull:{from:null,to:11}}], ['PR 해제',{pull:{from:11,to:null}}],
      ['작업 단계 이동',step('work','check')], ['여러 항목 중 결과',{priority:from,result:from}],
    ] as const;
    const management = [
      ['목표',{goal:from}], ['완료 조건',{criteria:from}], ['우선순위',{priority:from}], ['시작일',{start:from}],
      ['마감일',{due:from}], ['책임자',{owner:from}], ['리뷰 필수',{reviewRequired:from}],
      ['보류',{hold:{from:null,to:'사유'}}], ['보류 해제',{hold:{from:'사유',to:null}}],
      ['선행 관계',{predecessor:from}], ['결정 요청',{decisionRequested:from}], ['정한 사항',{agentDecision:from}],
      ['수정 요청',{request:from}], ['수정 승인',{title:from}], ['판단 단계 이동',step('check','work')],
      ['시작',{step:{from:null,to:{key:'req'}},status:{from:'todo',to:'active'}}],
    ] as const;
    for (const [name,changes] of [...work,...management]) {
      await test.step(name,async () => {
        const actor = await addSignedInUser(t.db,name,secret);
        await t.db.query("insert into mandu.memberships(project_id,user_id,role) values($1,$2,'member')",[t.project.id,actor.id]);
        await t.db.query(`insert into mandu.task_changes(task_id,version,changed_by,requested_by,changes)
          select id,version,$2,$3,$4 from mandu.tasks where public_id=$1`,
          [t.task,actor.id,name==='수정 승인'?t.member.id:null,changes]);
        const blocked = work.some(([label]) => name === label);
        expect((await t.history(actor)).canPass,name).toBe(!blocked);
        if (blocked) await t.change(actor,{inspection:inspect(t.state.head)},400,'inspection.self');
      });
    }
    await t.change(t.manager,{inspection:inspect(t.state.head)});
    await t.change(t.manager,{priority:'urgent'});
    expect((await t.history()).items[0].reason).toBeNull();
    await t.change(t.manager,{criteria:criteria+' 변경'});
    expect((await t.history()).items[0].reason).toBe('criteria');
    await t.change(t.manager,{inspection:inspect(t.state.head)});
    await t.change(t.owner,{ownerId:t.manager.publicId});
    await t.change(t.owner,{ownerId:t.ai.publicId});
    expect((await t.history()).items[0].reason).toBe('participated');
    await t.change(t.manager,{inspection:inspect(t.state.head)},400,'inspection.self');
  } finally { await t.close(); }
});

test('일반 업무의 사람 작업자는 최신 커밋에 한해 이유를 남기고 독립 검수 없이 진행한다', async () => {
  const t = await reviewTeam(false,'','solo');
  try {
    const solo = {reason:'개인 작업으로 직접 확인',heads:inspect(t.state.head).heads};
    await t.change(t.owner,{step:'next',solo},400,'inspection.invalid');
    await t.change(t.owner,{step:'next'});
    const params = {step:'next',solo};
    await t.change(t.owner,{inspection:inspect(t.state.head)},400,'inspection.self');
    await t.change(null,params,401);
    await t.change(t.other,params,403);
    await t.change(t.member,params,403);
    await t.change(t.manager,params,400);
    expect((await t.history(t.manager)).canSolo).toBe(false);
    await t.change(t.owner,{...params,solo:{...solo,reason:'\u200b'}},400,'inspection.invalid');
    await t.change(t.owner,{...params,inspection:inspect(t.state.head)},400,'inspection.invalid');
    t.state.unavailable=true;
    await t.change(t.owner,params,400,'inspection.unavailable');
    t.state.unavailable=false;
    t.state.head='a'.repeat(40);
    await t.change(t.owner,params,400,'inspection.changed');
    const heads = inspect(t.state.head).heads;
    expect((await t.change(t.owner,{step:'next',solo:{...solo,heads}})).status).toBe('done');
    await t.change(t.owner,{step:'next',solo:{...solo,heads}},403);
    expect((await t.history()).items[0]).toMatchObject({verdict:'solo',results:[],heads,opinion:solo.reason,by:{id:t.owner.publicId}});
  } finally { await t.close(); }
});

test('리뷰 필수 업무는 작업한 사람이 단계 권한이 있어도 독립 검수를 생략할 수 없다', async () => {
  const t=await reviewTeam(true);
  try {
    await t.change(t.owner,{priority:'high',result:'결과 작성'});
    await t.change(t.ai,{step:'next'});
    expect((await t.history(t.owner)).canMove).toBe(true);
    expect((await t.history(t.owner)).canSolo).toBe(false);
    await t.change(t.owner,{step:'next',solo:{reason:'혼자 작업',heads:inspect(t.state.head).heads}},403);
  } finally { await t.close(); }
});

test('제목과 확인 방법을 결과에서 분리하고 다른 절의 번호 없는 조건과 빈 조건을 보존한다', async () => {
  const t=await reviewTeam();
  try {
    for (const title of ['[확인 방법]','## 확인 방법']) {
      await t.change(t.ai,{criteria:['[완료 조건]',criteria,'일반 문장',title,'- 화면 확인','기록 확인','# 추가 조건','마지막 문장'].join('\r\n')});
      expect(await t.history()).toMatchObject({criteria:[...criteria.split('\n'),'일반 문장','마지막 문장'],reference:'- 화면 확인\n기록 확인'});
      await t.change(t.manager,{inspection:{...inspect(t.state.head),results:Array(4).fill('pass')}});
    }
    await t.change(t.ai,{criteria:'[기능] 알림을 표시한다 [확인]\n#42 관련 변경\n#제목\n조건'});
    expect((await t.history()).criteria).toEqual(['[기능] 알림을 표시한다 [확인]','조건']);
    await t.change(t.ai,{criteria:'[조건]\n# 확인 방법\n자료 확인'});
    expect(await t.history()).toMatchObject({criteria:[''],reference:'자료 확인'});
    await t.change(t.manager,{inspection:{...inspect(t.state.head),results:['pass']}});
    expect((await t.history()).items[1].criteria).toHaveLength(4);
  } finally { await t.close(); }
});

test('휴대전화와 컴퓨터에서 일곱 항목을 채우고 하나만 수정한 뒤 참고와 의견을 확인한다', async ({page},testInfo) => {
  const t = await reviewTeam();
  const lines = ['읽은 알림을 개수에서 제외한다','다른 사람의 개수는 유지한다','모든 알림을 읽으면 숫자를 숨긴다',
    '새 알림이 오면 개수를 갱신한다','다시 접속해도 읽은 상태를 유지한다','목록에서 해당 업무를 연다','휴대전화와 컴퓨터에서 표시가 같다']
    .map((line,i) => (i+1)+'. '+line);
  try {
    await t.change(t.manager,{criteria:['[완료 조건]',...lines,'','[확인 방법]','두 계정으로 로그인해 알림을 비교합니다.'].join('\n')});
    await t.change(t.ai,{step:'next'});
    await page.context().addCookies([{name:SESSION_COOKIE,value:t.member.sessionToken,url:t.origin}]);
    await page.goto(t.origin+'/projects/'+t.project.publicId+'/tasks/'+t.task);
    const panel = page.getByRole('region',{name:'독립 검수'});
    await panel.getByRole('button',{name:'검수 기록'}).click();
    await expect(panel.getByRole('combobox')).toHaveCount(8);
    await panel.getByRole('button',{name:/확인 방법/}).click();
    await expect(panel.getByText('두 계정으로 로그인해 알림을 비교합니다.')).toBeVisible();
    await panel.getByRole('button',{name:/확인 방법/}).click();
    await panel.getByRole('button',{name:'모두 통과로 채우기'}).click();
    for (const label of [...lines,'최종 판단']) await expect(panel.getByLabel(label)).toHaveValue('pass');
    await panel.getByLabel(lines[2]!).selectOption('changes');
    await expect(panel.getByLabel('최종 판단')).toHaveValue('changes');
    await expect(panel.getByLabel(lines[3]!)).toHaveValue('pass');
    await expect(panel.getByRole('button',{name:'검수 기록 후 단계 통과'})).toHaveCount(0);
    await panel.getByLabel('전체 의견').fill('모두 읽은 뒤에도 숫자 0이 보입니다.');
    for (const [name,width,height] of [['desktop',1366,1080],['mobile',390,844]] as const) {
      await page.setViewportSize({width,height});
      await panel.evaluate((element) => element.scrollIntoView({block:'center'}));
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(width);
      const fields = panel.getByRole('combobox');
      const first = await fields.first().boundingBox();
      const last = await fields.last().boundingBox();
      expect(last!.y-first!.y).toBeLessThan(460);
      await page.screenshot({path:testInfo.outputPath('form-'+name+'.png')});
    }
    await panel.getByRole('button',{name:'기록하기',exact:true}).click();
    await expect(panel.getByRole('button',{name:'자세히'})).toBeVisible();
    await expect(panel.getByText('모두 읽은 뒤에도 숫자 0이 보입니다.')).toBeVisible();
    expect((await t.history()).items[0].results).toEqual(lines.map((_,i)=>i===2?'changes':'pass'));
  } finally { await page.close(); await t.close(); }
});

test('작업한 사람이 화면에서 이유를 남기면 단독 진행이 검수 통과와 구분된다',async ({page},testInfo) => {
  const t=await reviewTeam(false,'','solo');
  try {
    await t.change(t.owner,{step:'next'});
    await page.context().addCookies([{name:SESSION_COOKIE,value:t.owner.sessionToken,url:t.origin}]);
    await page.goto(t.origin+'/projects/'+t.project.publicId+'/tasks/'+t.task);
    const panel=page.getByRole('region',{name:'독립 검수'});
    await panel.getByRole('button',{name:'독립 검수 없이 진행'}).click();
    const proceed=panel.getByRole('button',{name:'이유를 남기고 진행'});
    await expect(proceed).toBeDisabled();
    await panel.getByLabel('독립 검수 없이 진행하는 이유').fill('개인 작업으로 직접 확인했습니다.');
    await panel.evaluate((element) => element.scrollIntoView({block:'center'}));
    await page.screenshot({path:testInfo.outputPath('solo.png')});
    await proceed.click();
    await expect(page.getByRole('button',{name:/리뷰.*끝남/})).toBeVisible();
    await page.getByRole('tab',{name:'작업 결과'}).click();
    await expect(panel.getByText('독립 검수 없이 진행',{exact:true})).toBeVisible();
    await expect(panel.getByText('유효한 검수')).toHaveCount(0);
    await expect(panel.getByText('개인 작업으로 직접 확인했습니다.')).toBeVisible();
  } finally { await page.close(); await t.close(); }
});

test('다시 열고 리뷰 필수로 바꿔도 이전 흐름에서 작업 단계를 넘긴 계정은 통과할 수 없다', async () => {
  const t=await reviewTeam();
  try {
    await t.lifecycle('cancel');
    await t.lifecycle('reopen');
    await t.change(t.ai,{status:'active'});
    await t.change(t.owner,{step:'next'});
    expect((await t.history(t.owner)).canPass).toBe(false);
    await t.lifecycle('cancel');
    await t.lifecycle('reopen');
    await t.change(t.admin,{reviewRequired:true});
    await t.change(t.ai,{status:'active'});
    await t.change(t.owner,{inspection:inspect(t.state.head)},400,'inspection.self');
  } finally { await t.close(); }
});

test('이관 전 세션을 먼저 닫은 옛 책임자와 시작 전 관리 세션을 구분한다',async () => {
  const t=await reviewTeam();
  const tx=await t.db.connect();
  try {
    const former=await addSignedInAgent(t.db,'이전 담당',secret,t.owner.id);
    await t.db.query("insert into mandu.memberships(project_id,user_id,role) values($1,$2,'member')",[t.project.id,former.id]);
    await t.change(t.owner,{ownerId:former.publicId});
    expect(await t.linkSession(former,t.task)).toBe(t.task);
    await t.db.query("update mandu.agent_work set state='ended',ended_at=now(),end_reason='session' where user_id=$1",[former.id]);
    await t.change(t.owner,{ownerId:t.ai.publicId});
    await tx.query('begin');
    await tx.query(`insert into mandu.agent_work(task_id,user_id,device_id,tool,session_key,resumed,state,signal_at,started_at,ended_at,end_reason)
      select k.id,d.user_id,d.id,'claude-code',$3,false,'ended',k.created_at,k.created_at,k.created_at,'session'
      from mandu.tasks k, mandu.agent_devices d where k.public_id=$1 and d.user_id=$2`,[t.task,t.manager.id,Buffer.alloc(32)]);
    await tx.query(`insert into mandu.task_workers(task_id,user_id,confirmed)
      select k.id,u.id,false from mandu.tasks k,mandu.users u where k.public_id=$1 and u.id in ($2,$3)
      on conflict (task_id,user_id) do update set confirmed=false`,[t.task,t.manager.id,former.id]);
    const participants = async () => (await tx.query(`select mandu_private.worked_on(k,$2) as former,
      mandu_private.worked_on(k,$3) as manager from mandu.tasks k where k.public_id=$1`,[t.task,former.id,t.manager.id])).rows[0];
    expect(await participants()).toEqual({former:false,manager:false});
    await tx.query(readFileSync(new URL('../../packages/db/migrations/044_inspection_backfill.sql',import.meta.url),'utf8'));
    await tx.query(readFileSync(new URL('../../packages/db/migrations/046_inspection_previous_owner.sql',import.meta.url),'utf8'));
    expect(await participants()).toEqual({former:true,manager:false});
  } finally { await tx.query('rollback'); tx.release(); await t.close(); }
});

test('보관한 프로젝트의 사람 작업자도 독립 검수 없이 진행할 수 없다',async () => {
  const t=await reviewTeam(false,'','solo');
  try {
    await t.change(t.owner,{step:'next'});
    await t.db.query("update mandu.projects set state='archived' where id=$1",[t.project.id]);
    await t.change(t.owner,{step:'next',solo:{reason:'직접 확인',heads:inspect(t.state.head).heads}},403);
  } finally { await t.close(); }
});

test('이관 시점에 취소된 업무에서도 진행 중 책임자였던 계정은 남는다', async () => {
  const t=await reviewTeam();
  const tx=await t.db.connect();
  try {
    await t.change(t.owner,{ownerId:t.manager.publicId});
    expect(await t.linkSession(t.manager,t.task)).toBe(t.task);
    await t.db.query("update mandu.agent_work set state='ended',ended_at=now(),end_reason='session' where user_id=$1",[t.manager.id]);
    await t.lifecycle('cancel');
    await tx.query('begin');
    await tx.query('update mandu.task_workers set confirmed=false where user_id=$1',[t.manager.id]);
    await tx.query(readFileSync(new URL('../../packages/db/migrations/044_inspection_backfill.sql',import.meta.url),'utf8'));
    await tx.query(readFileSync(new URL('../../packages/db/migrations/046_inspection_previous_owner.sql',import.meta.url),'utf8'));
    const row=await tx.query('select mandu_private.worked_on(k,$2) as participated from mandu.tasks k where public_id=$1',[t.task,t.manager.id]);
    expect(row.rows[0].participated).toBe(true);
  } finally { await tx.query('rollback'); tx.release(); await t.close(); }
});

async function writing(human = false, enable = true) {
  const t = await team('creation');
  const setting = t.settings + '/creation';
  const change = async (enabled: boolean, version = 2) => {
    const result = await t.call(t.owner, setting, { enabled }, version);
    expect(result.statusCode, result.body).toBe(200);
  };
  await t.connect();
  if (enable) await change(true);
  const actor = human ? t.owner : t.ai;
  const path = human ? t.pulls.slice(0, -6) : t.worker;
  const start = await t.call(actor, path, { status: 'active', ...(human && { ownerId: t.owner.publicId }) }, 1, randomUUID(), true);
  expect(start.statusCode, start.body).toBe(200);
  const create = path + '/pulls/create';
  const refs = { head: 'fix/' + t.task, base: 'main' };
  const input = { ...refs, projectVersion: 3, title: '읽지 않은 알림 @team', body: '개수를 갱신합니다 @example/team' };
  const submit = (op = randomUUID(), version = 2) => t.call(actor, create, input, version, op);
  const check = (version = 3) => t.call(t.owner, t.pulls + '/create', { ...refs, projectVersion: 3, checkOnly: true }, version);
  return { ...t, actor, path, setting, change, create, refs, input, submit, check };
}

test('PR 만들기에서 책임자인 AI가 요청하면 한 건만 보내고 업무와 이력에 연결한다', async () => {
  const t = await writing();
  try {
    const op = randomUUID();
    const first = await t.submit(op);
    expect(first.statusCode, first.body + t.logs.filter((s) => s.includes('request failed'))).toBe(200);
    expect(first.json()).toEqual({ state: 'linked', version: 4, number: 43 });
    expect((await t.submit(op)).json()).toEqual(first.json());
    expect((await t.call(t.ai, t.create, { ...t.input, body: '다른 글' }, 2, op)).statusCode).toBe(409);
    expect(t.creation.writes).toEqual([{ ...t.refs, title: '읽지 않은 알림 ＠team',
      body: 'Mandu: ' + t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task + ' (AI)\n\n개수를 갱신합니다 ＠example/team' }]);
    expect(t.creation.searches[0]).toContain('head=example%3Afix%2F');
    const after = await t.saved();
    expect(after.links).toMatchObject([{ number: 43, head: t.state.head }]);
    expect(after.requests).toMatchObject([{ actor: Number(t.ai.id), source: t.refs.head, target: 'main', number: 43 }]);
    expect(JSON.stringify([after, t.logs])).not.toMatch(/write-only|fixture-only|개수를 갱신합니다/);
    const task = (await t.call(t.ai, t.worker)).json().task;
    expect(task.pulls.items[0].url).toBe('https://github.com/example/private/pull/43');
    expect(task.history.some((h: {changes: object}) => 'pullRequested' in h.changes)).toBe(true);
    expect(task.inspections.canPass).toBe(false);
  } finally { await t.close(); }
});

test('PR 만들기에서 책임자인 사람의 본문에 닫히지 않은 주석이 있어도 업무 주소와 요청 유형이 먼저 보인다', async () => {
  const t = await writing(true);
  try {
    const input = { ...t.input, body: '<!-- @reader' };
    expect((await t.call(t.owner, t.create, input, 2)).json()).toEqual({ state: 'linked', version: 4, number: 43 });
    expect(t.creation.writes).toHaveLength(1);
    expect(t.creation.writes[0]?.body).toBe('Mandu: ' + t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task + ' (human)\n\n<!-- ＠reader');
    expect((await t.saved()).links).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 응답 도중 업무가 바뀌면 번호만 보존하고 최신 버전으로 확인할 때 연결한다', async () => {
  const t = await writing();
  try {
    t.creation.afterSend = async () => {
      const edit = await t.call(t.owner, t.pulls.slice(0, -6), { goal: '새 목표' }, 3, randomUUID(), true);
      expect(edit.statusCode, edit.body).toBe(200);
    };
    expect((await t.submit()).statusCode).toBe(409);
    expect(await t.saved()).toMatchObject({ version: '4', links: null, requests: [{ number: 43 }] });
    expect((await t.check(3)).statusCode).toBe(409);
    expect((await t.check(4)).json()).toMatchObject({ state: 'linked' });
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 수동으로 해제한 번호는 재시도해도 연결됐다고 표시하지 않는다', async () => {
  const t = await writing();
  try {
    expect((await t.submit()).statusCode).toBe(200);
    expect((await t.call(t.owner, t.pulls, { number: 43, link: false }, 4)).statusCode).toBe(200);
    expect((await t.submit(randomUUID(), 5)).statusCode).toBe(409);
    expect((await t.saved()).links).toBeNull();
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 로그인, 사전 승인, 사람 소유자 설정과 작업 단계의 책임자를 모두 확인한다', async () => {
  const t = await writing(false, false);
  try {
    const web = t.pulls + '/create';
    const setting = { enabled: true };
    await t.refused(null, t.setting, setting, 401, 'unauthenticated', 2);
    for (const who of [t.other, t.member, t.admin]) await t.refused(who, t.setting, setting, 403, 'forbidden', 2);
    await t.refused(t.ai, t.setting, setting, 400, 'invalid_request', 2);
    await t.refused(t.ai, t.create, t.input, 403, 'forbidden', 2);
    expect((await t.call(t.ai, t.worker)).json().task.pulls.creation).toBeUndefined();
    await t.change(true);
    await t.refused(null, web, t.input, 401, 'unauthenticated', 2);
    for (const who of [t.other, t.member, t.admin, t.owner]) await t.refused(who, web, t.input, 403, 'forbidden', 2);
    await t.refused(t.ai, web, t.input, 400, 'invalid_request', 2);
    for (const extra of [{ head: 'fork:feature' }, { head: 'a/../b' }, { head: 'a%2Fb' }, { head: 'bad?x' }, { head: 'main' },
      { head: 'v.lock' }, { head: 'a//b' }, { head: 'refs/heads/feature' }, { head: 'a\nb' }, { base: 'test' },
      { repository: 78 }, { owner: t.other.publicId }, { title: ' ' }, { checkOnly: true }]) {
      await t.refused(t.ai, t.create, { ...t.input, ...extra }, 400, 'invalid_request', 2);
    }
    await t.refused(t.ai, t.create, t.input, 409, 'version_conflict', 1);
    await t.db.query("update mandu.projects set state='archived' where id=$1", [t.project.id]);
    await t.refused(t.owner, t.setting, { enabled: false }, 403, 'forbidden', 3);
    await t.refused(t.ai, t.create, t.input, 403, 'forbidden', 2);
    await t.db.query("update mandu.projects set state='active' where id=$1", [t.project.id]);
    await t.db.query("update mandu.tasks set status='done',closed_at=now() where public_id=$1", [t.task]);
    await t.refused(t.ai, t.create, t.input, 403, 'forbidden', 2);
    expect(t.creation.writes).toHaveLength(0);
  } finally { await t.close(); }
});

test('PR 만들기에서 서버가 허용하지 않은 연결은 읽기만 되고 쓰기 승인 없이도 기존 PR이 갱신된다', async () => {
  const t = await team();
  try {
    await t.connect();
    await t.refused(t.owner, t.settings + '/creation', { enabled: true }, 403, 'forbidden', 2);
    expect((await t.call(t.owner, t.pulls, link)).statusCode).toBe(200);
    expect((await t.call(t.owner, t.pulls)).json().pulls.items[0].current.title).toBe(t.state.title);
    expect(t.creation.writes).toHaveLength(0);
  } finally { await t.close(); }
});

test('PR 만들기에서 설치 쓰기 권한이 없거나 토큰 발급이 거절돼도 상태를 계속 읽는다', async () => {
  const t = await writing();
  try {
    t.creation.issue = false;
    await t.refused(t.ai, t.create, t.input, 400, 'invalid_request', 2);
    t.creation.grant = false;
    await t.refused(t.ai, t.create, t.input, 403, 'forbidden', 2);
    expect((await t.call(t.ai, t.worker)).json().task.pulls.creation).toBeUndefined();
    expect((await t.call(t.ai, t.worker + '/pulls', link, 2)).statusCode).toBe(200);
    expect((await t.call(t.owner, t.pulls)).json().pulls.items[0].current.title).toBe(t.state.title);
    expect(t.creation.writes).toHaveLength(0);
  } finally { await t.close(); }
});

test('PR 만들기에서 열린 PR이 있으면 연결만 하고 포크의 PR은 거절한다', async () => {
  const t = await writing(true);
  try {
    t.creation.open = true;
    t.creation.fork = true;
    await t.refused(t.owner, t.create, t.input, 400, 'invalid_request', 2);
    t.creation.fork = false;
    expect((await t.submit()).json()).toMatchObject({ number: 43, state: 'linked' });
    expect(t.creation.writes).toHaveLength(0);
    expect((await t.saved()).links).toHaveLength(1);
  } finally { await t.close(); }
});

for (const same of [true, false]) {
  test('PR 만들기에서 ' + (same ? '같은' : '다른') + ' 요청 번호 두 건이 동시에 빈 목록을 받아도 한 번만 보낸다', async () => {
    const t = await writing();
    try {
      let release!: () => void;
      const joined = new Promise<void>((resolve) => { release = resolve; });
      t.creation.afterSearch = async () => {
        if (t.creation.searches.length === 2) release();
        await joined;
      };
      const op = randomUUID();
      const results = await Promise.all([t.submit(op), t.submit(same ? op : randomUUID())]);
      expect(results.some((result) => result.json().state === 'linked')).toBe(true);
      expect(t.creation.writes).toHaveLength(1);
      expect((await t.saved()).links).toHaveLength(1);
      expect((await t.saved()).requests).toHaveLength(1);
    } finally { await t.close(); }
  });
}

for (const cause of ['응답 유실', '시간 초과']) {
  test('PR 만들기에서 ' + cause + ' 뒤에는 다시 요청해도 조회만 하고 사람이 다시 확인하면 연결한다', async () => {
    const t = await writing();
    try {
      t.creation.afterSend = async () => { throw cause === '응답 유실' ? new Error('lost') : new DOMException('timeout','TimeoutError'); };
      const op = randomUUID();
      expect((await t.submit(op)).json()).toEqual({ state: 'unknown', version: 3, number: null });
      expect((await t.submit(op)).json().state).toBe('unknown');
      expect((await t.submit(randomUUID(), 3)).json().state).toBe('unknown');
      expect((await t.check()).json().state).toBe('unknown');
      expect((await t.call(t.ai, t.worker)).json().task.pulls.creation.requests).toMatchObject([t.refs]);
      expect((await t.saved()).links).toBeNull();
      t.creation.open = true;
      expect((await t.check()).json()).toMatchObject({ number: 43, state: 'linked' });
      expect(t.creation.searches.filter(q => q.includes('state=open'))).toHaveLength(5);
      expect(t.creation.searches.filter(q => q.includes('state=closed'))).toHaveLength(1);
      expect(t.creation.writes).toHaveLength(1);
    } finally { await t.close(); }
  });
}

for (const action of ['보류', '설정 해제', '연결 해제', '책임자 교체', '서버 권한 회수']) {
  test('PR 만들기에서 발송 직전 ' + action + ' 시 한 건도 보내지 않는다', async () => {
    const t = await writing();
    try {
      t.creation.beforeSend = async () => {
        const path = t.pulls.slice(0, -6);
        if (action === '설정 해제') return t.change(false, 3);
        if (action === '서버 권한 회수') {
          await t.db.query('update mandu.agent_tokens set revoked_at=now() where user_id=$1', [t.ai.id]);
          return;
        }
        const changed = action === '보류' ? await t.call(t.owner, path + '/hold', { reason: '보류' }, 2)
          : action === '연결 해제' ? await t.call(t.owner, t.settings, { connect: false }, 3)
          : await t.call(t.owner, path, { ownerId: t.member.publicId }, 2, randomUUID(), true);
        expect(changed.statusCode, changed.body).toBe(200);
      };
      const result = await t.submit();
      expect(result.statusCode, result.body).toBe(action === '서버 권한 회수' ? 401 : 403);
      expect(t.creation.writes).toHaveLength(0);
      expect(await t.saved()).toMatchObject({ requests: null, links: null });
    } finally { await t.close(); }
  });
}

test('PR 만들기에서 발송 후 책임자가 바뀌면 받은 번호는 기록하고 이전 책임자의 다음 요청은 거절한다', async () => {
  const t = await writing();
  try {
    t.creation.afterSend = async () => {
      const edit = await t.call(t.owner, t.pulls.slice(0, -6), { ownerId: t.member.publicId }, 3, randomUUID(), true);
      expect(edit.statusCode, edit.body).toBe(200);
    };
    expect((await t.submit()).statusCode).toBe(403);
    expect(await t.saved()).toMatchObject({ requests: [{ number: 43, linked_at: null }], links: null });
    await t.refused(t.ai, t.create, { ...t.input, head: 'different' }, 403, 'forbidden', 4);
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 작성 중 저장소를 다시 연결하면 옛 화면의 요청은 보내지 않는다', async () => {
  const t = await writing();
  try {
    expect((await t.call(t.owner, t.settings, { connect: false }, 3)).statusCode).toBe(200);
    expect((await t.call(t.owner, t.settings, { connect: true }, 4)).statusCode).toBe(200);
    await t.change(true, 5);
    await t.refused(t.ai, t.create, t.input, 409, 'version_conflict', 2);
    expect(t.creation.writes).toHaveLength(0);
  } finally { await t.close(); }
});

test('PR 만들기에서 업무가 사라져도 발송한 기록은 유지한다', async () => {
  const t = await writing();
  try {
    const fk = await t.db.query(`select confdeltype from pg_constraint where conrelid='mandu.pull_requests'::regclass
      and confrelid='mandu.tasks'::regclass`);
    expect(fk.rows).toEqual([{ confdeltype: 'n' }]);
  } finally { await t.close(); }
});

test('PR 만들기에서 발송 직후 서버가 종료돼도 다른 프로세스가 다시 보내지 않는다', async () => {
  const t = await writing();
  try {
    const op = randomUUID();
    const child = fork(fileURLToPath(new URL('./pull-crash.mjs', import.meta.url)), [], { execArgv: [] });
    const stopped = new Promise((resolve, reject) => {
      child.once('exit', resolve);
      child.once('error', reject);
    });
    child.send({ approval: t.approval, url: t.create, headers: bearer(t.ai.agentToken!),
      payload: { update: { expectedVersion: 2, operationId: op }, params: t.input } });
    expect(await stopped).toBe(73);
    expect(await t.saved()).toMatchObject({ requests: [{ operation: op, dispatch: true, number: null }] });
    expect((await t.submit(op)).json().state).toBe('unknown');
    expect((await t.check()).json().state).toBe('unknown');
    t.creation.open = true;
    expect((await t.check()).json().state).toBe('linked');
    expect(t.creation.writes).toHaveLength(0);
    expect((await t.saved()).links).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 새 PR을 연결하면 이전 검수를 무효화하고 참여한 계정의 통과를 막는다', async () => {
  const t = await writing();
  try {
    const update = await t.call(t.ai, t.path, { criteria }, 2, randomUUID(), true);
    expect(update.statusCode, update.body).toBe(200);
    expect((await t.call(t.ai, t.worker + '/pulls', link, 3)).statusCode).toBe(200);
    const task = t.pulls.slice(0, -6);
    const review = await t.call(t.admin, task, { inspection: inspect(t.state.head) }, 4, randomUUID(), true);
    expect(review.statusCode, review.body).toBe(200);
    expect((await t.submit(randomUUID(), review.json().task.version)).json().state).toBe('linked');
    const inspection = (await t.call(t.ai, t.worker + '/inspections')).json();
    expect(inspection.items[0].reason).toBe('linked');
    expect(inspection.canPass).toBe(false);
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 만들기에서 소유자가 켜면 휴대전화와 컴퓨터에 공개 범위를 알리고 응답을 잃으면 조회만 한다', async ({ page }, testInfo) => {
  const t = await writing(true, false);
  try {
    await page.context().addCookies([{ name: SESSION_COOKIE, value: t.owner.sessionToken, url: t.origin }]);
    const root = t.origin + '/projects/' + t.project.publicId;
    const task = root + '/tasks/' + t.task;
    await page.goto(task);
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await expect(page.getByLabel('PR 번호')).toBeVisible();
    await expect(page.getByRole('button', { name: 'PR 만들기' })).toHaveCount(0);
    await page.goto(root + '/settings');
    const enable = page.getByRole('checkbox', { name: /업무에서 PR 만들기 허용/ });
    await enable.click();
    await expect(enable).toBeChecked();
    await expect.poll(async () => (await t.saved()).enabled).toBe(true);
    await page.goto(task);
    await page.getByRole('tab', { name: '작업 결과' }).click();
    await page.getByRole('button', { name: 'PR 만들기' }).click();
    const dialog = page.getByRole('dialog', { name: 'PR 만들기' });
    await expect(dialog.getByText(/GitHub에 공개/)).toBeVisible();
    await expect(dialog.getByLabel('대상 브랜치')).toHaveValue('main');
    await dialog.getByLabel('원본 브랜치').fill('fix/count-' + t.task.slice(0, 6));
    await dialog.getByLabel('PR 제목').fill('읽지 않은 알림 개수 갱신');
    await dialog.getByLabel('PR 본문').fill('알림을 읽으면 목록과 상단의 개수가 함께 줄어듭니다.');
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 930 });
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('create-' + width + '.png') });
    }
    t.creation.afterSend = async () => { throw new Error('lost'); };
    await dialog.getByRole('button', { name: 'PR 만들기' }).click();
    await expect(page.getByText(/확인이 필요합니다. 다시 보내지/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('check-390.png') });
    expect(t.creation.writes[0]?.body).toContain('(human)');
    t.creation.open = true;
    await page.getByRole('button', { name: '다시 확인', exact: true }).click();
    await expect(page.getByRole('link', { name: /#43/ })).toBeVisible();
    expect(t.creation.writes).toHaveLength(1);
  } finally { await page.close(); await t.close(); }
});

for (const [status, message, reason] of [
  [422, 'Head sha can’t be blank', 'invalid'], [422, 'No commits between main and topic', 'noChanges'],
  [422, 'Validation Failed', 'invalid'], [403, 'Resource not accessible', 'permission'], [404, 'Not Found', 'missing'],
] as const) {
  test('PR 거절 ' + status + ' ' + message + ' 뒤에는 새 요청으로 같은 원본을 다시 보낼 수 있다', async () => {
    const t = await writing();
    try {
      t.creation.response = Response.json({ message: 'private-response', errors: [{ message }] }, { status });
      const op = randomUUID();
      const first = (await t.submit(op)).json();
      expect(first).toMatchObject({ state: 'rejected', reason });
      expect((await t.saved()).requests).toMatchObject([{ rejection: reason }]);
      expect(JSON.stringify([first, t.logs, await t.saved()])).not.toContain('private-response');
      t.creation.response = null;
      expect((await t.submit(op)).json()).toMatchObject({ state: 'rejected', reason });
      expect(t.creation.writes).toHaveLength(1);
      expect((await t.submit(randomUUID(), first.version)).json().state).toBe('linked');
      expect(t.creation.writes).toHaveLength(2);
    } finally { await t.close(); }
  });
}

test('PR 거절 422 이미 열린 PR은 다시 찾아 연결하고 새로 보내지 않는다', async () => {
  const t = await writing();
  try {
    t.creation.afterSend = async () => { t.creation.open = true; };
    t.creation.response = Response.json({ message: 'Validation Failed', errors: [{ message: 'A pull request already exists for example:fix' }] }, { status: 422 });
    expect((await t.submit()).json()).toMatchObject({ state: 'linked', number: 43 });
    expect(t.creation.searches).toHaveLength(2);
    expect(t.creation.writes).toHaveLength(1);
    expect((await t.saved()).links).toHaveLength(1);
  } finally { await t.close(); }
});

for (const status of [403, 429]) {
  test('PR 속도 제한 ' + status + '은 거절로 남기고 대기 중에는 다시 보내지 않는다', async () => {
    const t = await writing();
    try {
      t.creation.response = Response.json({ message: 'rate limit' }, { status, headers: { 'retry-after': '120' } });
      const first = (await t.submit()).json();
      expect(first).toMatchObject({ state: 'rejected', reason: 'rate' });
      expect((await t.submit(randomUUID(), first.version)).statusCode).toBe(403);
      expect((await t.saved()).requests[0].released_at).toBeTruthy();
      expect(t.creation.writes).toHaveLength(1);
    } finally { await t.close(); }
  });
}

for (const status of [500, 503, 201, 422]) {
  test('PR 미확정 ' + status + ' 응답을 신뢰할 수 없으면 조회만 한다', async () => {
    const t = await writing();
    try {
      t.creation.response = status >= 500 ? Response.json({ message: 'error' }, { status }) : new Response('broken', { status });
      expect((await t.submit()).json().state).toBe('unknown');
      expect((await t.submit(randomUUID(), 3)).json().state).toBe('unknown');
      expect(t.creation.writes).toHaveLength(1);
    } finally { await t.close(); }
  });
}

for (const merged of [true, false]) {
  test('PR이 ' + (merged ? '병합' : '종료') + '된 번호를 확인한 뒤 같은 원본의 새 PR을 한 번 만든다', async () => {
    const t = await writing();
    try {
      const first = randomUUID();
      expect((await t.submit(first)).json().number).toBe(43);
      t.creation.open = false;
      expect((await t.submit(randomUUID(), 4)).statusCode).not.toBe(200);
      expect(t.creation.writes).toHaveLength(1);
      t.creation.closed = true;
      t.creation.merged = merged;
      t.creation.number = 44;
      const results = await Promise.all([t.submit(randomUUID(), 4), t.submit(randomUUID(), 4)]);
      expect(results.some(r => r.json().number === 44)).toBe(true);
      await t.submit(first);
      expect((await t.saved()).links).toHaveLength(2);
      expect(t.creation.writes).toHaveLength(2);
    } finally { await t.close(); }
  });
}

async function unresolved(short = false) {
  const t = await writing();
  if (short) t.refs.head = t.input.head = 'fix/count-' + t.task.slice(0, 6);
  t.creation.afterSend = async () => { throw new Error('lost'); };
  expect((await t.submit()).json().state).toBe('unknown');
  t.creation.afterSend = async () => {};
  const age = async () => t.db.query("update mandu.pull_requests set requested_at=now()-interval '11 minutes' where operation=$1", [(await t.saved()).requests[0].operation]);
  const dismiss = { ...t.refs, projectVersion: 3, dismiss: true };
  return { ...t, age, dismiss, web: t.pulls + '/create' };
}

test('PR 정리는 10분이 지나고 열린 PR과 닫힌 PR이 모두 없을 때 편집할 수 있는 사람만 한다', async () => {
  const t = await unresolved();
  try {
    await t.refused(t.owner, t.web, t.dismiss, 400, 'invalid_request', 3);
    await t.age();
    await t.refused(null, t.web, t.dismiss, 401, 'unauthenticated', 3);
    for (const who of [t.member, t.other]) await t.refused(who, t.web, t.dismiss, 403, 'forbidden', 3);
    await t.refused(t.ai, t.create, t.dismiss, 400, 'invalid_request', 3);
    t.creation.open = true;
    await t.refused(t.owner, t.web, t.dismiss, 400, 'invalid_request', 3);
    t.creation.open = false;
    t.creation.closed = true;
    await t.refused(t.owner, t.web, t.dismiss, 400, 'invalid_request', 3);
    t.creation.closed = false;
    t.creation.closedFailure = true;
    await t.refused(t.owner, t.web, t.dismiss, 400, 'invalid_request', 3);
    t.creation.closedFailure = false;
    const result = await t.call(t.owner, t.web, t.dismiss, 3);
    expect(result.json()).toMatchObject({ state: 'dismissed', version: 4 });
    const [record] = (await t.saved()).requests;
    expect(record.dismissed_by).toBe(Number(t.owner.id));
    expect(record.released_at).toBeTruthy();
    expect((await t.call(t.ai, t.worker)).json().task.history[0].changes.pullDismissed).toBeTruthy();
    expect((await t.submit(randomUUID(), 4)).json().state).toBe('linked');
    expect(t.creation.writes).toHaveLength(2);
  } finally { await t.close(); }
});

test('PR 정리와 새 요청이 동시에 오면 이전 버전으로 다시 보내지 않는다', async () => {
  const t = await unresolved();
  try {
    await t.age();
    const [dismissed] = await Promise.all([t.call(t.owner, t.web, t.dismiss, 3), t.submit(randomUUID(), 3)]);
    expect(dismissed.json().state).toBe('dismissed');
    expect(t.creation.writes).toHaveLength(1);
    expect((await t.saved()).requests).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 미확정 안내는 설정을 끄고 리뷰로 넘어가도 남고 담당 AI가 조회로 연결한다', async () => {
  const t = await unresolved();
  try {
    await t.change(false, 3);
    const edit = async (params: object, version: number) => t.call(t.ai, t.worker, params, version, randomUUID(), true);
    expect((await edit({ result: '완료' }, 3)).statusCode).toBe(200);
    expect((await edit({ step: 'next' }, 4)).statusCode).toBe(200);
    const review = await edit({ step: 'next' }, 5);
    expect(review.json().task).toMatchObject({ status: 'review', pullPending: true });
    const view = (await t.call(t.ai, t.worker)).json().task.pulls.creation;
    expect(view).toMatchObject({ allowed: false, requests: [t.refs] });
    await t.refused(t.ai, t.create, { ...t.input, projectVersion: 4 }, 403, 'forbidden', 6);
    t.creation.open = true;
    const checked = await t.call(t.ai, t.create, { ...t.refs, projectVersion: 4, checkOnly: true }, 6);
    expect(checked.json().state).toBe('linked');
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('리뷰 중인 사람이 만들기를 끈 상태에서 미확정 안내를 보고 미생성 정리를 확인한다', async ({ page }, testInfo) => {
  const t = await unresolved(true);
  try {
    await t.age();
    await t.change(false, 3);
    const edit = async (params: object, version: number) => t.call(t.ai, t.worker, params, version, randomUUID(), true);
    await edit({ result: '알림을 읽으면 상단의 개수도 함께 줄어듭니다' }, 3);
    await edit({ step: 'next' }, 4);
    expect((await edit({ step: 'next' }, 5)).json().task.status).toBe('review');
    await page.context().addCookies([{ name: SESSION_COOKIE, value: t.owner.sessionToken, url: t.origin }]);
    await page.goto(t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task);
    await expect(page.getByRole('button', { name: '다시 확인', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PR 만들기' })).toHaveCount(0);
    await page.getByRole('tab', { name: '내용', exact: true }).click();
    await expect(page.getByText(/확인되지 않은 PR이 있습니다/)).toBeVisible();
    await page.getByRole('tab', { name: '작업 결과' }).click();
    const dismiss = page.getByRole('button', { name: '만들어지지 않음' });
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 930 });
      await expect(dismiss).toBeVisible();
      await dismiss.scrollIntoViewIfNeeded();
      expect(await page.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('resolve-' + width + '.png') });
    }
    await dismiss.click();
    await page.getByRole('dialog').getByRole('button', { name: '만들어지지 않음' }).click();
    await expect(dismiss).toHaveCount(0);
    await expect.poll(async () => (await t.saved()).requests[0].dismissed_by).toBe(Number(t.owner.id));
    expect(t.creation.writes).toHaveLength(1);
    await expect(page.getByRole('button', { name: '다시 확인', exact: true })).toHaveCount(0);
  } finally { await page.close(); await t.close(); }
});

test('PR 정리는 보관된 프로젝트와 완료 업무에서 거절한다', async () => {
  const t = await unresolved();
  try {
    await t.age();
    await t.db.query("update mandu.projects set state='archived' where id=$1", [t.project.id]);
    await t.refused(t.owner, t.web, t.dismiss, 403, 'forbidden', 3);
    await t.db.query("update mandu.projects set state='active' where id=$1", [t.project.id]);
    await t.db.query("update mandu.tasks set status='done',closed_at=now() where public_id=$1", [t.task]);
    await t.refused(t.owner, t.web, t.dismiss, 403, 'forbidden', 3);
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('연결 전 업무가 바뀌어 번호만 남은 PR도 종료를 확인한 뒤 같은 원본으로 새로 만들 수 있다', async () => {
  const t = await writing();
  try {
    t.creation.afterSend = async () => {
      await t.call(t.owner, t.pulls.slice(0, -6), { goal: '새 목표' }, 3, randomUUID(), true);
    };
    expect((await t.submit()).statusCode).toBe(409);
    t.creation.afterSend = async () => {};
    t.creation.closed = true;
    t.creation.open = false;
    t.creation.number = 44;
    expect((await t.submit(randomUUID(), 4)).json()).toMatchObject({ state: 'linked', number: 44 });
    expect(t.creation.writes).toHaveLength(2);
  } finally { await t.close(); }
});

test('다른 업무의 미연결 요청은 원본 재사용으로 사라지지 않는다', async () => {
  const t = await unresolved();
  try {
    await t.db.query('update mandu.pull_requests set number=43 where operation=$1', [(await t.saved()).requests[0].operation]);
    t.creation.closed = true;
    t.creation.number = 44;
    const other = await t.call(t.owner, '/api/v1/projects/' + t.project.publicId + '/tasks', { title: '다른 업무', ownerId: t.ai.publicId }, 0);
    const path = '/worker/v1/tasks/' + other.json().task.id;
    expect((await t.call(t.ai, path, { status: 'active' }, 1, randomUUID(), true)).statusCode).toBe(200);
    const created = await t.call(t.ai, path + '/pulls/create', t.input, 2);
    expect(created.json()).toMatchObject({ state: 'linked', number: 44 });
    expect(t.creation.writes).toHaveLength(2);
    expect((await t.saved()).requests[0].released_at).toBeNull();
    expect((await t.call(t.ai, t.worker)).json().task.pullPending).toBe(true);
  } finally { await t.close(); }
});

test('깨진 속도 제한 응답은 미확정으로 두고 다른 원본의 쓰기도 대기한다', async () => {
  const t = await writing();
  try {
    t.creation.response = new Response('broken', { status: 429, headers: { 'retry-after': '120' } });
    expect((await t.submit()).json().state).toBe('unknown');
    t.creation.response = null;
    await t.refused(t.ai, t.create, { ...t.input, head: 'other' }, 403, 'forbidden', 3);
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('PR 정리에서 다시 열린 PR을 놓치지 않도록 전체 상태를 한 번에 조회한다', async () => {
  const t = await unresolved();
  try {
    await t.age();
    t.creation.closed = true;
    t.creation.afterSearch = async () => { t.creation.open = true; t.creation.closed = false; };
    const before = t.creation.searches.length;
    await t.refused(t.owner, t.web, t.dismiss, 400, 'invalid_request', 3);
    expect(t.creation.searches.slice(before)).toHaveLength(1);
    expect(t.creation.searches.at(-1)).toContain('state=all');
    expect(t.creation.writes).toHaveLength(1);
  } finally { await t.close(); }
});

test('응답을 잃은 뒤 같은 원본의 예전 PR은 제외하고 요청 이후 닫힌 한 건을 확인하면 다시 쓸 수 있다', async () => {
  const t = await unresolved();
  try {
    t.creation.closed = true;
    t.creation.closedAt = '2020-01-01T00:00:00Z';
    expect((await t.check()).json().state).toBe('unknown');
    t.creation.closedAt = new Date().toISOString();
    expect((await t.check()).json()).toMatchObject({ number: 43, state: 'linked' });
    expect(t.creation.writes).toHaveLength(1);
    t.creation.number = 44;
    expect((await t.submit(randomUUID(), 4)).json()).toMatchObject({ state: 'linked', number: 44 });
    expect(t.creation.writes).toHaveLength(2);
  } finally { await t.close(); }
});

test('PR 거절을 화면에서 확인하고 입력한 글을 유지한 채 다시 요청한다', async ({ page }, testInfo) => {
  const t = await writing(true);
  try {
    t.creation.response = Response.json({ message: 'Validation failed', errors: [{ message: 'No commits between main and topic' }] }, { status: 422 });
    await page.context().addCookies([{ name: SESSION_COOKIE, value: t.owner.sessionToken, url: t.origin }]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(t.origin + '/projects/' + t.project.publicId + '/tasks/' + t.task);
    await page.getByRole('tab', { name: '작업 결과' }).click();
    const button = page.getByRole('button', { name: 'PR 만들기' });
    await button.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('원본 브랜치').fill('fix/notice-' + t.task.slice(0, 6));
    await dialog.getByLabel('PR 제목').fill('읽지 않은 알림 개수 갱신');
    await dialog.getByLabel('PR 본문').fill('상단의 개수를 갱신합니다.');
    await dialog.getByRole('button', { name: 'PR 만들기' }).click();
    const note = page.getByRole('note').filter({ hasText: '두 브랜치에 차이가 없습니다' });
    await expect(note).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 확인', exact: true })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '두 브랜치에 차이가 없습니다' })).toHaveCount(0, { timeout: 12_000 });
    await expect(note).toBeVisible();
    await expect(button).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('refused-390.png') });
    t.creation.response = null;
    await button.click();
    await expect(dialog.getByLabel('PR 본문')).toHaveValue('상단의 개수를 갱신합니다.');
    await dialog.getByRole('button', { name: 'PR 만들기' }).click();
    await expect(page.getByRole('link', { name: /#43/ })).toBeVisible();
    expect(t.creation.writes).toHaveLength(2);
  } finally { await page.close(); await t.close(); }
});

test('업무 흐름 편집을 제안하면 검수가 유지되고 승인하면 기존 검수가 무효가 된다', async () => {
  const t = await reviewTeam();
  try {
    const task = await t.change(t.manager, { inspection: inspect(t.state.head) });
    const steps = task.steps.map((s: { key: string }) => s.key === 'check' ? { ...s, label: '인수 확인' } : s);
    const proposal = await t.call(t.owner, t.path + '/flow', { steps }, t.current());
    expect(proposal.statusCode, proposal.body).toBe(200);
    expect((await t.history()).items[0].reason).toBeNull();
    const request = proposal.json().task.changeRequests[0];
    const approve = '/api/v1/change-requests/' + request.id + '/approve';
    expect((await t.call(t.ai, approve.replace('/api/', '/worker/'), {}, 0)).statusCode).toBe(403);
    const approved = await t.call(t.admin, approve, {}, 0);
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await t.history()).items[0].reason).toBe('flow');
  } finally { await t.close(); }
});
