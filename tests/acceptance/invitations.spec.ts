import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { createHarness, expectError, type Harness, type LoggedIn, projectDetail, projectIds, write } from './http.js';

/* 초대, 역할 변경, 이탈과 보관.
   초대는 대상 계정을 정해서 만들고 그 계정만 수락할 수 있다. 수락할 때 초대한 사람의 권한을 다시 확인한다. */

let harness: Harness;

test.beforeAll(() => {
  harness = createHarness();
});

test.afterAll(async () => {
  await harness.dispose();
});

interface Invitation {
  id: string;
  role: string;
  expiresAt: string;
}

/** 앨리스가 소유한 새 프로젝트를 API로 만든다. */
async function newProject(ownerAccount: LoggedIn): Promise<string> {
  await harness.owner.query('update mandu.users set can_create_projects = true where id = $1', [ownerAccount.userId]);
  const response = await write(ownerAccount.context, '/api/v1/projects', { name: `초대 시험 ${randomUUID().slice(0, 8)}`, timeZone: 'Asia/Seoul' });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).project.id as string;
}

async function invite(from: APIRequestContext, projectId: string, target: LoggedIn, role: string): Promise<Invitation> {
  const response = await write(from, `/api/v1/projects/${projectId}/invitations`, { accountId: target.me.id, role });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).invitation as Invitation;
}

async function receivedInvitations(context: APIRequestContext): Promise<Array<{ id: string; projectName: string; role: string; invitedBy: string }>> {
  const response = await context.get('/api/v1/invitations');
  expect(response.status()).toBe(200);
  return (await response.json()).invitations;
}

/** 초대하고 바로 수락해 구성원으로 만든다. */
async function join(ownerAccount: LoggedIn, projectId: string, target: LoggedIn, role: string): Promise<void> {
  const invitation = await invite(ownerAccount.context, projectId, target, role);
  expect((await write(target.context, `/api/v1/invitations/${invitation.id}/accept`)).status()).toBe(200);
}

const accessVersion = async (projectId: string) =>
  Number((await harness.owner.query<{ access_version: string }>('select access_version from mandu.projects where public_id = $1', [projectId])).rows[0]!.access_version);

test('초대받은 계정에만 초대가 보이고, 수락하면 그 역할의 구성원이 된다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);

  const invitation = await invite(alice.context, projectId, bob, 'member');
  expect(Date.parse(invitation.expiresAt)).toBeGreaterThan(Date.now());

  const received = (await receivedInvitations(bob.context)).filter((item) => item.id === invitation.id);
  expect(received).toEqual([expect.objectContaining({ role: 'member', invitedBy: '앨리스 시험', projectName: expect.stringContaining('초대 시험') })]);
  expect((await receivedInvitations(carol.context)).map((item) => item.id)).not.toContain(invitation.id);
  // 수락 전에는 프로젝트가 보이지 않는다.
  expect(await projectIds(bob.context)).not.toContain(projectId);

  const accepted = await write(bob.context, `/api/v1/invitations/${invitation.id}/accept`);
  expect(accepted.status(), await accepted.text()).toBe(200);

  expect(await projectIds(bob.context)).toContain(projectId);
  const detail = await projectDetail(bob.context, projectId);
  expect(detail.role).toBe('member');
  expect(detail.members.map((member) => [member.displayName, member.role])).toEqual([
    ['앨리스 시험', 'owner'],
    ['밥 시험', 'member'],
  ]);
  expect((await receivedInvitations(bob.context)).map((item) => item.id)).not.toContain(invitation.id);
});

test('다른 계정은 남의 초대를 수락할 수 없고, 있는지도 알 수 없다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);
  const invitation = await invite(alice.context, projectId, bob, 'member');

  const stolen = await write(carol.context, `/api/v1/invitations/${invitation.id}/accept`);
  const absent = await write(carol.context, `/api/v1/invitations/${randomUUID()}/accept`);
  await expectError(stolen, 403, 'forbidden');
  await expectError(absent, 403, 'forbidden');
  expect(await stolen.json()).toEqual(await absent.json());
  expect(await projectIds(carol.context)).not.toContain(projectId);

  // 원래 대상은 여전히 수락할 수 있다.
  expect((await write(bob.context, `/api/v1/invitations/${invitation.id}/accept`)).status()).toBe(200);
});

test('수락했거나 취소했거나 거절했거나 만료된 초대는 다시 쓸 수 없다', async () => {
  const [alice, bob] = await Promise.all([harness.login('alice'), harness.login('bob')]);
  const projectId = await newProject(alice);

  // 수락한 초대
  const used = await invite(alice.context, projectId, bob, 'member');
  expect((await write(bob.context, `/api/v1/invitations/${used.id}/accept`)).status()).toBe(200);
  await expectError(await write(bob.context, `/api/v1/invitations/${used.id}/accept`), 403, 'forbidden');

  // 제외된 뒤 예전 초대를 다시 수락해도 권한이 돌아오지 않는다.
  const before = await projectDetail(alice.context, projectId);
  expect((await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/remove`, {}, { expectedVersion: before.version })).status()).toBe(200);
  await expectError(await write(bob.context, `/api/v1/invitations/${used.id}/accept`), 403, 'forbidden');
  expect(await projectIds(bob.context)).not.toContain(projectId);

  // 취소한 초대
  const canceled = await invite(alice.context, projectId, bob, 'member');
  expect((await write(alice.context, `/api/v1/invitations/${canceled.id}/cancel`)).status()).toBe(200);
  await expectError(await write(bob.context, `/api/v1/invitations/${canceled.id}/accept`), 403, 'forbidden');

  // 거절한 초대
  const declined = await invite(alice.context, projectId, bob, 'member');
  expect((await write(bob.context, `/api/v1/invitations/${declined.id}/decline`)).status()).toBe(200);
  await expectError(await write(bob.context, `/api/v1/invitations/${declined.id}/accept`), 403, 'forbidden');

  // 만료된 초대
  const expired = await invite(alice.context, projectId, bob, 'member');
  await harness.owner.query("update mandu.invitations set expires_at = now() - interval '1 second' where public_id = $1", [expired.id]);
  expect((await receivedInvitations(bob.context)).map((item) => item.id)).not.toContain(expired.id);
  await expectError(await write(bob.context, `/api/v1/invitations/${expired.id}/accept`), 403, 'forbidden');

  expect(await projectIds(bob.context)).not.toContain(projectId);
});

test('이미 구성원인 계정은 초대할 수 없어, 초대로 역할이 바뀌지 않는다', async () => {
  const [alice, bob] = await Promise.all([harness.login('alice'), harness.login('bob')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'member');

  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: bob.me.id, role: 'admin' }), 400, 'invalid_request');
  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: alice.me.id, role: 'admin' }), 400, 'invalid_request');
  expect((await projectDetail(bob.context, projectId)).role).toBe('member');
});

test('없는 계정이나 정지된 계정, 소유자 역할로는 초대할 수 없다', async () => {
  const alice = await harness.login('alice');
  const projectId = await newProject(alice);
  const path = `/api/v1/projects/${projectId}/invitations`;

  await expectError(await write(alice.context, path, { accountId: randomUUID(), role: 'member' }), 400, 'invalid_request');
  await expectError(await write(alice.context, path, { accountId: 'not-an-account', role: 'member' }), 400, 'invalid_request');
  const bob = await harness.login('bob');
  await expectError(await write(alice.context, path, { accountId: bob.me.id, role: 'owner' }), 400, 'invalid_request');
  await expectError(await write(alice.context, path, { accountId: bob.me.id, role: 'superuser' }), 400, 'invalid_request');
});

test('팀장은 팀원만 초대하고 바꿀 수 있으며, 팀원은 아무도 초대할 수 없다', async () => {
  const [alice, bob, carol, dave] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol'), harness.login('dave')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  await join(alice, projectId, carol, 'member');
  const invitations = `/api/v1/projects/${projectId}/invitations`;

  // 팀장
  await expectError(await write(bob.context, invitations, { accountId: dave.me.id, role: 'admin' }), 403, 'forbidden');
  const byAdmin = await invite(bob.context, projectId, dave, 'member');
  expect((await write(dave.context, `/api/v1/invitations/${byAdmin.id}/accept`)).status()).toBe(200);

  let detail = await projectDetail(alice.context, projectId);
  const role = (target: LoggedIn, value: string, by: LoggedIn, version: number) =>
    write(by.context, `/api/v1/projects/${projectId}/members/${target.me.id}/role`, { role: value }, { expectedVersion: version });

  expect((await role(dave, 'member', bob, detail.version)).status()).toBe(200);
  detail = await projectDetail(alice.context, projectId);
  await expectError(await role(dave, 'admin', bob, detail.version), 403, 'forbidden');
  await expectError(await role(bob, 'member', bob, detail.version), 403, 'forbidden');
  await expectError(await role(alice, 'member', bob, detail.version), 403, 'forbidden');
  await expectError(await write(bob.context, `/api/v1/projects/${projectId}/members/${alice.me.id}/remove`, {}, { expectedVersion: detail.version }), 403, 'forbidden');

  // 팀원
  await expectError(await write(carol.context, invitations, { accountId: dave.me.id, role: 'member' }), 403, 'forbidden');
  await expectError(await role(dave, 'member', carol, detail.version), 403, 'forbidden');
  await expectError(await (await carol.context.get(invitations)), 403, 'forbidden');

  // 소유자는 팀장 역할도 줄 수 있다.
  expect((await role(carol, 'admin', alice, detail.version)).status()).toBe(200);
  expect((await projectDetail(carol.context, projectId)).role).toBe('admin');
});

test('초대한 사람이 권한을 잃으면 그 초대는 수락할 수 없다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  const invitation = await invite(bob.context, projectId, carol, 'member');

  const detail = await projectDetail(alice.context, projectId);
  expect((await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/role`, { role: 'member' }, { expectedVersion: detail.version })).status()).toBe(200);

  await expectError(await write(carol.context, `/api/v1/invitations/${invitation.id}/accept`), 403, 'forbidden');
  expect(await projectIds(carol.context)).not.toContain(projectId);
});

test('역할 변경과 제외는 최신 버전에서만 되고, 권한이 줄면 접근 버전이 오른다', async () => {
  const [alice, bob] = await Promise.all([harness.login('alice'), harness.login('bob')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  const detail = await projectDetail(alice.context, projectId);
  const rolePath = `/api/v1/projects/${projectId}/members/${bob.me.id}/role`;

  // 오래된 버전으로는 바꿀 수 없다.
  await expectError(await write(alice.context, rolePath, { role: 'member' }, { expectedVersion: detail.version - 1 }), 409, 'version_conflict');
  expect((await projectDetail(bob.context, projectId)).role).toBe('admin');

  const before = await accessVersion(projectId);
  const changed = await write(alice.context, rolePath, { role: 'member' }, { expectedVersion: detail.version });
  expect(changed.status(), await changed.text()).toBe(200);
  expect((await changed.json()).project.version).toBe(detail.version + 1);
  expect(await accessVersion(projectId)).toBe(before + 1);

  // 같은 버전으로 한 번 더 보내면 이미 바뀐 뒤라 충돌한다.
  await expectError(await write(alice.context, rolePath, { role: 'member' }, { expectedVersion: detail.version }), 409, 'version_conflict');

  const removed = await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/remove`, {}, { expectedVersion: detail.version + 1 });
  expect(removed.status()).toBe(200);
  expect(await accessVersion(projectId)).toBe(before + 2);
  await expectError(await bob.context.get(`/api/v1/projects/${projectId}`), 403, 'forbidden');
});

test('소유자는 혼자 나갈 수 없고, 다른 구성원은 스스로 나갈 수 있다', async () => {
  const [alice, bob] = await Promise.all([harness.login('alice'), harness.login('bob')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'member');
  let detail = await projectDetail(alice.context, projectId);

  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/leave`, {}, { expectedVersion: detail.version }), 403, 'forbidden');
  expect(await projectIds(alice.context)).toContain(projectId);

  expect((await write(bob.context, `/api/v1/projects/${projectId}/leave`, {}, { expectedVersion: detail.version })).status()).toBe(200);
  expect(await projectIds(bob.context)).not.toContain(projectId);
  detail = await projectDetail(alice.context, projectId);
  expect(detail.members.map((member) => member.role)).toEqual(['owner']);
});

test('보관한 프로젝트는 읽을 수만 있고, 복원하면 다시 바꿀 수 있다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  const pending = await invite(alice.context, projectId, carol, 'member');
  let detail = await projectDetail(alice.context, projectId);

  // 보관은 소유자만 한다.
  await expectError(await write(bob.context, `/api/v1/projects/${projectId}/archive`, {}, { expectedVersion: detail.version }), 403, 'forbidden');
  expect((await write(alice.context, `/api/v1/projects/${projectId}/archive`, {}, { expectedVersion: detail.version })).status()).toBe(200);

  detail = await projectDetail(bob.context, projectId);
  expect(detail.state).toBe('archived');
  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: carol.me.id, role: 'member' }), 403, 'forbidden');
  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/role`, { role: 'member' }, { expectedVersion: detail.version }), 403, 'forbidden');
  await expectError(await write(carol.context, `/api/v1/invitations/${pending.id}/accept`), 403, 'forbidden');

  expect((await write(alice.context, `/api/v1/projects/${projectId}/restore`, {}, { expectedVersion: detail.version })).status()).toBe(200);
  detail = await projectDetail(alice.context, projectId);
  expect(detail.state).toBe('active');
  expect((await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/role`, { role: 'member' }, { expectedVersion: detail.version })).status()).toBe(200);
});

test('소유자와 팀장은 보낸 초대를 보고, 팀장은 자기 권한 밖의 초대를 취소할 수 없다', async () => {
  const [alice, bob, carol, dave] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol'), harness.login('dave')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  const adminInvite = await invite(alice.context, projectId, carol, 'admin');
  const memberInvite = await invite(bob.context, projectId, dave, 'member');

  const listed = await bob.context.get(`/api/v1/projects/${projectId}/invitations`);
  expect(listed.status()).toBe(200);
  const rows = (await listed.json()).invitations as Array<{ id: string; role: string; account: { displayName: string }; invitedBy: string }>;
  expect(rows.map((row) => [row.id, row.role, row.account.displayName, row.invitedBy]).sort()).toEqual(
    [
      [adminInvite.id, 'admin', '캐럴 시험', '앨리스 시험'],
      [memberInvite.id, 'member', '데이브 시험', '밥 시험'],
    ].sort(),
  );

  await expectError(await write(bob.context, `/api/v1/invitations/${adminInvite.id}/cancel`), 403, 'forbidden');
  expect((await write(bob.context, `/api/v1/invitations/${memberInvite.id}/cancel`)).status()).toBe(200);
  // 초대받은 사람은 취소할 수 없다. 거절만 한다.
  await expectError(await write(carol.context, `/api/v1/invitations/${adminInvite.id}/cancel`), 403, 'forbidden');
});

test('팀장은 다시 초대하는 방법으로도 소유자가 보낸 팀장 초대를 바꾸거나 없앨 수 없다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  const byOwner = await invite(alice.context, projectId, carol, 'admin');

  await expectError(await write(bob.context, `/api/v1/projects/${projectId}/invitations`, { accountId: carol.me.id, role: 'member' }), 403, 'forbidden');

  const received = (await receivedInvitations(carol.context)).filter((item) => item.projectName.includes('초대 시험') && item.id === byOwner.id);
  expect(received).toEqual([expect.objectContaining({ role: 'admin', invitedBy: '앨리스 시험' })]);
  // 소유자는 같은 사람에게 보낸 초대를 새 초대로 바꿀 수 있다.
  const replaced = await invite(alice.context, projectId, carol, 'member');
  await expectError(await write(carol.context, `/api/v1/invitations/${byOwner.id}/accept`), 403, 'forbidden');
  expect((await write(carol.context, `/api/v1/invitations/${replaced.id}/accept`)).status()).toBe(200);
});

test('정지된 계정이 보낸 초대는 보이지 않고 수락할 수도 없다', async () => {
  // 다른 시험과 겹치지 않게 전용 계정을 관리자로 쓴다.
  const [alice, erin, carol] = await Promise.all([harness.login('alice'), harness.login('erin'), harness.login('carol')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, erin, 'admin');
  const invitation = await invite(erin.context, projectId, carol, 'member');

  await harness.owner.query('update mandu.users set disabled_at = now() where id = $1', [erin.userId]);
  try {
    expect((await receivedInvitations(carol.context)).map((item) => item.id)).not.toContain(invitation.id);
    await expectError(await write(carol.context, `/api/v1/invitations/${invitation.id}/accept`), 403, 'forbidden');
    expect(await projectIds(carol.context)).not.toContain(projectId);
  } finally {
    await harness.owner.query('update mandu.users set disabled_at = null where id = $1', [erin.userId]);
  }
});

test('보관한 프로젝트에서는 탈퇴와 초대 취소도 막고, 받은 초대는 거절만 할 수 있다', async () => {
  const [alice, bob, carol] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'member');
  const pending = await invite(alice.context, projectId, carol, 'member');
  let detail = await projectDetail(alice.context, projectId);
  expect((await write(alice.context, `/api/v1/projects/${projectId}/archive`, {}, { expectedVersion: detail.version })).status()).toBe(200);
  detail = await projectDetail(alice.context, projectId);
  const before = await accessVersion(projectId);

  await expectError(await write(bob.context, `/api/v1/projects/${projectId}/leave`, {}, { expectedVersion: detail.version }), 403, 'forbidden');
  await expectError(await write(alice.context, `/api/v1/invitations/${pending.id}/cancel`), 403, 'forbidden');
  expect((await receivedInvitations(carol.context)).map((item) => item.id)).not.toContain(pending.id);
  expect((await projectDetail(alice.context, projectId)).version).toBe(detail.version);
  expect(await accessVersion(projectId)).toBe(before);

  expect((await write(carol.context, `/api/v1/invitations/${pending.id}/decline`)).status()).toBe(200);
});

test('역할은 팀장과 팀원 두 가지뿐이라 다른 역할로는 초대하거나 바꿀 수 없다', async () => {
  const [alice, bob] = await Promise.all([harness.login('alice'), harness.login('bob')]);
  const projectId = await newProject(alice);
  for (const role of ['viewer', 'owner']) {
    await expectError(await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: bob.me.id, role }), 400, 'invalid_request');
  }
  await join(alice, projectId, bob, 'member');
  const detail = await projectDetail(alice.context, projectId);
  for (const role of ['viewer', 'owner']) {
    const response = await write(alice.context, `/api/v1/projects/${projectId}/members/${bob.me.id}/role`, { role }, { expectedVersion: detail.version });
    expect([400, 403], await response.text()).toContain(response.status());
  }
  expect((await projectDetail(bob.context, projectId)).role).toBe('member');
});

test('소유권은 받는 사람이 수락해야 넘어가고, 넘긴 사람은 팀장이 된다', async () => {
  const [alice, bob, carol, dave] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol'), harness.login('dave')]);
  const projectId = await newProject(alice);
  await join(alice, projectId, bob, 'admin');
  await join(alice, projectId, carol, 'member');
  const transfer = (by: LoggedIn, to: LoggedIn, version: number) =>
    write(by.context, `/api/v1/projects/${projectId}/members/${to.me.id}/transfer`, {}, { expectedVersion: version });
  const offers = async (who: LoggedIn) => (await receivedInvitations(who.context)).filter((item) => item.role === 'owner');
  let detail = await projectDetail(alice.context, projectId);

  // 소유자만 요청하고, 지금 구성원에게만 넘긴다. 자기 자신에게는 넘길 수 없다.
  await expectError(await transfer(bob, carol, detail.version), 403, 'forbidden');
  await expectError(await transfer(alice, dave, detail.version), 400, 'invalid_request');
  await expectError(await transfer(alice, alice, detail.version), 400, 'invalid_request');
  await expectError(await transfer(alice, carol, detail.version + 1), 409, 'version_conflict');

  // 요청만으로는 아무것도 바뀌지 않는다. 요청은 하나만 열려 있고 새 요청이 이전 요청을 대신한다.
  expect((await transfer(alice, bob, detail.version)).status()).toBe(200);
  expect((await transfer(alice, carol, detail.version)).status()).toBe(200);
  expect(await offers(bob)).toHaveLength(0);
  const [offer] = await offers(carol);
  expect(offer).toMatchObject({ role: 'owner', invitedBy: '앨리스 시험' });
  expect((await projectDetail(alice.context, projectId)).role).toBe('owner');

  // 받는 사람이 아니면 수락할 수 없고, 팀장은 이 요청을 취소할 수 없다.
  await expectError(await write(bob.context, `/api/v1/invitations/${offer!.id}/accept`), 403, 'forbidden');
  await expectError(await write(bob.context, `/api/v1/invitations/${offer!.id}/cancel`), 403, 'forbidden');

  // 거절하면 그대로다.
  expect((await write(carol.context, `/api/v1/invitations/${offer!.id}/decline`)).status()).toBe(200);
  await expectError(await write(carol.context, `/api/v1/invitations/${offer!.id}/accept`), 403, 'forbidden');

  // 받는 사람이 그사이 제외되면 요청을 쓸 수 없다.
  expect((await transfer(alice, carol, detail.version)).status()).toBe(200);
  const stale = (await offers(carol))[0]!;
  expect((await write(alice.context, `/api/v1/projects/${projectId}/members/${carol.me.id}/remove`, {}, { expectedVersion: detail.version })).status()).toBe(200);
  expect(await offers(carol)).toHaveLength(0);
  await expectError(await write(carol.context, `/api/v1/invitations/${stale.id}/accept`), 403, 'forbidden');

  // 수락하면 한 번에 바뀐다. 소유자는 여전히 한 명이고 접근 버전이 오른다.
  detail = await projectDetail(alice.context, projectId);
  const pending = await invite(alice.context, projectId, dave, 'admin');
  expect((await transfer(alice, bob, detail.version)).status()).toBe(200);
  const before = await accessVersion(projectId);
  expect((await write(bob.context, `/api/v1/invitations/${(await offers(bob))[0]!.id}/accept`)).status()).toBe(200);
  detail = await projectDetail(alice.context, projectId);
  expect(detail.members.map((member) => [member.displayName, member.role])).toEqual([
    ['밥 시험', 'owner'],
    ['앨리스 시험', 'admin'],
  ]);
  expect(detail.role).toBe('admin');
  expect(await accessVersion(projectId)).toBe(before + 1);
  // 이전 소유자가 보낸 팀장 초대는 팀장 권한으로는 줄 수 없어 닫힌다.
  await expectError(await write(dave.context, `/api/v1/invitations/${pending.id}/accept`), 403, 'forbidden');

  // 이전 소유자는 소유자의 일을 더 하지 못하고, 이제 나갈 수 있다. 새 소유자는 보관할 수 있다.
  await expectError(await write(alice.context, `/api/v1/projects/${projectId}/archive`, {}, { expectedVersion: detail.version }), 403, 'forbidden');
  await expectError(await transfer(alice, bob, detail.version), 403, 'forbidden');
  expect((await write(alice.context, `/api/v1/projects/${projectId}/leave`, {}, { expectedVersion: detail.version })).status()).toBe(200);
  detail = await projectDetail(bob.context, projectId);
  expect((await write(bob.context, `/api/v1/projects/${projectId}/archive`, {}, { expectedVersion: detail.version })).status()).toBe(200);
});
