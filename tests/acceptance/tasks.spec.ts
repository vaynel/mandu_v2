import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { apiUrl } from './env.js';
import { createHarness, expectError, type Harness, type LoggedIn, projectDetail, write } from './http.js';

/* 업무 등록, 수정, 상태 이동, 취소와 다시 열기.
   일반 업무는 사람이 시작과 완료를 기록한다. 허용되지 않은 이동은 사유와 함께 거절한다. */

let harness: Harness;

test.beforeAll(() => {
  harness = createHarness();
});

test.afterAll(async () => {
  await harness.dispose();
});

interface Task {
  id: string;
  title: string;
  status: string;
  priority: string;
  owner: { id: string; displayName: string } | null;
  start: string | null;
  due: string | null;
  parentId: string | null;
  reviewRequired: boolean;
  docsRequired: boolean;
  version: number;
  canEdit: boolean;
  subtasks: { total: number; open: number };
}

interface Team {
  projectId: string;
  alice: LoggedIn;
  bob: LoggedIn;
  carol: LoggedIn;
  dave: LoggedIn;
}

/** 앨리스가 소유자, 밥이 관리자, 캐럴이 구성원, 데이브가 열람자인 프로젝트. */
async function team(): Promise<Team> {
  const [alice, bob, carol, dave] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol'), harness.login('dave')]);
  await harness.owner.query('update mandu.users set can_create_projects = true where id = $1', [alice.userId]);
  const created = await write(alice.context, '/api/v1/projects', { name: `업무 시험 ${randomUUID().slice(0, 8)}`, timeZone: 'Asia/Seoul' });
  expect(created.status(), await created.text()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  for (const [who, role] of [[bob, 'admin'], [carol, 'member'], [dave, 'viewer']] as const) {
    const invited = await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: who.me.id, role });
    expect(invited.status(), await invited.text()).toBe(201);
    expect((await write(who.context, `/api/v1/invitations/${(await invited.json()).invitation.id}/accept`)).status()).toBe(200);
  }
  return { projectId, alice, bob, carol, dave };
}

async function createTask(context: APIRequestContext, projectId: string, params: Record<string, unknown>): Promise<Task> {
  const response = await write(context, `/api/v1/projects/${projectId}/tasks`, params);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as Task;
}

/** 업무 수정. 읽은 버전을 함께 보낸다. */
function patch(context: APIRequestContext, task: { id: string; version: number }, params: Record<string, unknown>): Promise<APIResponse> {
  return context.patch(`/api/v1/tasks/${task.id}`, {
    headers: { origin: apiUrl },
    data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params },
  });
}

async function changed(response: APIResponse): Promise<Task> {
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).task as Task;
}

async function listTasks(context: APIRequestContext, projectId: string, query = ''): Promise<Task[]> {
  const response = await context.get(`/api/v1/projects/${projectId}/tasks${query}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).tasks as Task[];
}

async function reason(response: APIResponse, status: number, code: string): Promise<string> {
  await expectError(response, status, code);
  return (await response.json()).message as string;
}

test('제목만으로 등록하면 할 일에 보통 우선순위로 들어가고 구성원 모두에게 보인다', async () => {
  const t = await team();

  const task = await createTask(t.carol.context, t.projectId, { title: '  초대 만료 정책 변경  ' });
  expect(task).toMatchObject({
    title: '초대 만료 정책 변경',
    status: 'todo',
    priority: 'normal',
    owner: null,
    start: null,
    due: null,
    parentId: null,
    reviewRequired: false,
    docsRequired: false,
    version: 1,
    subtasks: { total: 0, open: 0 },
  });

  for (const who of [t.alice, t.bob, t.carol, t.dave]) {
    expect((await listTasks(who.context, t.projectId)).map((item) => item.id)).toEqual([task.id]);
  }
  const detail = await t.dave.context.get(`/api/v1/tasks/${task.id}`);
  expect(detail.status()).toBe(200);
  expect((await detail.json()).task).toMatchObject({ id: task.id, title: '초대 만료 정책 변경', goal: '', criteria: '', createdBy: { displayName: '캐럴 시험' }, canEdit: false });
});

test('프로젝트 밖의 사람에게는 업무가 보이지 않고, 있는지도 알 수 없다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '비공개 업무' });
  const erin = await harness.login('erin');

  await expectError(await erin.context.get(`/api/v1/projects/${t.projectId}/tasks`), 403, 'forbidden');
  const denied = await erin.context.get(`/api/v1/tasks/${task.id}`);
  const absent = await erin.context.get(`/api/v1/tasks/${randomUUID()}`);
  await expectError(denied, 403, 'forbidden');
  expect(await denied.json()).toEqual(await absent.json());
  await expectError(await patch(erin.context, task, { title: '가로챈 제목' }), 403, 'forbidden');
  await expectError(await write(erin.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '몰래 넣은 업무' }), 403, 'forbidden');
  expect((await listTasks(t.alice.context, t.projectId)).map((item) => item.title)).toEqual(['비공개 업무']);
});

test('열람자는 등록도 수정도 못 하고, 구성원은 자기가 만들었거나 맡은 업무만 고친다', async () => {
  const t = await team();
  const byAlice = await createTask(t.alice.context, t.projectId, { title: '앨리스의 업무' });
  const byCarol = await createTask(t.carol.context, t.projectId, { title: '캐럴의 업무' });

  await expectError(await write(t.dave.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '열람자의 업무' }), 403, 'forbidden');
  await expectError(await patch(t.dave.context, byCarol, { title: '열람자가 고침' }), 403, 'forbidden');

  await expectError(await patch(t.carol.context, byAlice, { title: '남의 업무를 고침' }), 403, 'forbidden');
  expect((await changed(await patch(t.carol.context, byCarol, { title: '캐럴이 고친 제목' }))).title).toBe('캐럴이 고친 제목');

  // 책임자로 지정되면 그 업무를 고칠 수 있다.
  const assigned = await changed(await patch(t.alice.context, byAlice, { ownerId: t.carol.me.id }));
  expect(assigned.owner).toEqual({ id: t.carol.me.id, displayName: '캐럴 시험' });
  expect((await changed(await patch(t.carol.context, assigned, { priority: 'high' }))).priority).toBe('high');

  // 관리자는 모든 업무를 고친다.
  const latest = (await listTasks(t.bob.context, t.projectId)).find((item) => item.id === byCarol.id)!;
  expect((await changed(await patch(t.bob.context, latest, { priority: 'urgent' }))).priority).toBe('urgent');
});

test('목표, 완료 조건, 책임자, 우선순위, 일정을 고치면 버전이 오르고 다시 읽어도 같다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '결제 재시도 간격 조정' });

  const updated = await changed(
    await patch(t.alice.context, task, {
      goal: '재시도 간격을 지수 방식으로 바꾼다',
      criteria: '3회 실패 후 알림이 한 번만 간다',
      ownerId: t.bob.me.id,
      priority: 'high',
      start: '2026-12-24',
      due: '2026-12-31',
      reviewRequired: true,
      docsRequired: true,
    }),
  );
  expect(updated).toMatchObject({ priority: 'high', start: '2026-12-24', due: '2026-12-31', reviewRequired: true, docsRequired: true, version: 2 });
  expect(updated.owner?.displayName).toBe('밥 시험');

  const detail = (await (await t.dave.context.get(`/api/v1/tasks/${task.id}`)).json()).task;
  expect(detail).toMatchObject({ goal: '재시도 간격을 지수 방식으로 바꾼다', criteria: '3회 실패 후 알림이 한 번만 간다', version: 2 });

  // 목표와 완료 조건은 바뀔 때마다 이전 내용을 남긴다.
  const { rows } = await harness.owner.query<{ revision: number; goal: string }>(
    'select r.revision, r.goal from mandu.task_revisions r join mandu.tasks k on k.id = r.task_id where k.public_id = $1 order by r.revision',
    [task.id],
  );
  expect(rows).toEqual([
    { revision: 1, goal: '' },
    { revision: 2, goal: '재시도 간격을 지수 방식으로 바꾼다' },
  ]);
});

test('읽은 뒤 다른 사람이 고친 업무는 덮어쓰지 않는다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '동시에 고치는 업무' });

  await changed(await patch(t.bob.context, task, { priority: 'urgent' }));
  await expectError(await patch(t.alice.context, task, { priority: 'low' }), 409, 'version_conflict');
  expect((await listTasks(t.alice.context, t.projectId))[0]).toMatchObject({ priority: 'urgent', version: 2 });
});

test('값이 맞지 않으면 저장하지 않고 이유를 알려 준다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '검증 시험' });
  const erin = await harness.login('erin');

  expect(await reason(await patch(t.alice.context, task, { start: '2026-12-31', due: '2026-12-01' }), 400, 'invalid_request')).toBe('task.dates_out_of_order');
  expect(await reason(await patch(t.alice.context, task, { ownerId: erin.me.id }), 400, 'invalid_request')).toBe('task.owner_not_member');
  await expectError(await patch(t.alice.context, task, { priority: 'asap' }), 400, 'invalid_request');
  await expectError(await patch(t.alice.context, task, { start: '2026-02-30' }), 400, 'invalid_request');
  await expectError(await patch(t.alice.context, task, { title: '   ' }), 400, 'invalid_request');
  await expectError(await patch(t.alice.context, task, { title: 'x'.repeat(201) }), 400, 'invalid_request');
  await expectError(await patch(t.alice.context, task, {}), 400, 'invalid_request');
  await expectError(await patch(t.alice.context, task, { projectId: randomUUID() }), 400, 'invalid_request');
  await expectError(await write(t.alice.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '' }), 400, 'invalid_request');

  expect((await listTasks(t.alice.context, t.projectId))[0]).toMatchObject({ version: 1, start: null, due: null, owner: null });
});

test('일반 업무는 책임자를 정한 뒤 시작하고, 진행 중에서 바로 완료한다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '회의록 정리' });

  // 책임자 없이는 시작할 수 없다.
  expect(await reason(await patch(t.alice.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.owner_required');
  // 할 일에서 리뷰 중이나 완료로 건너뛸 수 없다.
  for (const status of ['review', 'done']) {
    expect(await reason(await patch(t.alice.context, task, { status }), 400, 'invalid_request')).toBe('task.move_not_allowed');
  }

  task = await changed(await patch(t.alice.context, task, { ownerId: t.carol.me.id, status: 'active' }));
  expect(task.status).toBe('active');
  // 책임자인 구성원이 직접 완료를 기록한다.
  task = await changed(await patch(t.carol.context, task, { status: 'done' }));
  expect(task.status).toBe('done');

  // 완료한 업무는 다시 열기 전에는 옮길 수 없다.
  expect(await reason(await patch(t.alice.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.move_not_allowed');
});

test('리뷰가 필수인 업무는 리뷰 중을 거쳐야 완료되고, 수정 요청으로 되돌릴 수 있다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '초대 만료 로직 변경', ownerId: t.carol.me.id, reviewRequired: true });
  expect(task).toMatchObject({ reviewRequired: true, owner: { displayName: '캐럴 시험' } });

  task = await changed(await patch(t.carol.context, task, { status: 'active' }));
  expect(await reason(await patch(t.carol.context, task, { status: 'done' }), 400, 'invalid_request')).toBe('task.review_required');

  task = await changed(await patch(t.carol.context, task, { status: 'review' }));
  // 리뷰 중에는 리뷰 필수를 끌 수 없다. 기존 리뷰를 건너뛰는 길이 된다.
  expect(await reason(await patch(t.carol.context, task, { reviewRequired: false }), 400, 'invalid_request')).toBe('task.review_locked');
  // 수정 요청: 진행 중으로 되돌린다.
  task = await changed(await patch(t.bob.context, task, { status: 'active' }));
  task = await changed(await patch(t.carol.context, task, { status: 'review' }));
  // 책임자 본인은 자기 업무의 리뷰를 통과시킬 수 없다.
  expect(await reason(await patch(t.carol.context, task, { status: 'done' }), 400, 'invalid_request')).toBe('task.review_by_other');
  task = await changed(await patch(t.bob.context, task, { status: 'done' }));
  expect(task.status).toBe('done');
});

test('필수 하위 업무가 열려 있으면 상위 업무를 완료할 수 없고, 하위 업무는 한 단계만 둔다', async () => {
  const t = await team();
  let parent = await createTask(t.alice.context, t.projectId, { title: '결제 서비스 이전', ownerId: t.alice.me.id });
  let child = await createTask(t.alice.context, t.projectId, { title: '데이터 옮기기', parentId: parent.id, ownerId: t.bob.me.id });
  expect(child.parentId).toBe(parent.id);

  // 하위 업무 아래에 다시 하위 업무를 둘 수 없다.
  expect(await reason(await write(t.alice.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '손자 업무', parentId: child.id }), 400, 'invalid_request')).toBe('task.parent_not_allowed');

  parent = (await listTasks(t.alice.context, t.projectId)).find((item) => item.id === parent.id)!;
  expect(parent.subtasks).toEqual({ total: 1, open: 1 });
  parent = await changed(await patch(t.alice.context, parent, { status: 'active' }));
  expect(await reason(await patch(t.alice.context, parent, { status: 'done' }), 400, 'invalid_request')).toBe('task.subtasks_open');

  child = await changed(await patch(t.bob.context, child, { status: 'active' }));
  await changed(await patch(t.bob.context, child, { status: 'done' }));
  parent = (await listTasks(t.alice.context, t.projectId)).find((item) => item.id === parent.id)!;
  expect(parent.subtasks).toEqual({ total: 1, open: 0 });
  expect((await changed(await patch(t.alice.context, parent, { status: 'done' }))).status).toBe('done');
});

test('취소와 다시 열기는 소유자와 관리자가 사유와 함께 한다', async () => {
  const t = await team();
  let task = await createTask(t.carol.context, t.projectId, { title: '취소될 업무', ownerId: t.carol.me.id });
  const cancel = (who: LoggedIn, body: Record<string, unknown>, target = task) =>
    write(who.context, `/api/v1/tasks/${target.id}/cancel`, body, { expectedVersion: target.version });
  const reopen = (who: LoggedIn, body: Record<string, unknown>, target = task) =>
    write(who.context, `/api/v1/tasks/${target.id}/reopen`, body, { expectedVersion: target.version });

  await expectError(await cancel(t.carol, { reason: '필요 없어짐' }), 403, 'forbidden');
  await expectError(await cancel(t.bob, { reason: '   ' }), 400, 'invalid_request');
  task = await changed(await cancel(t.bob, { reason: '정책이 바뀌어 필요 없어짐' }));
  expect(task.status).toBe('canceled');

  // 취소한 업무는 기본 목록에서 빠지고, 요청하면 함께 보인다.
  expect((await listTasks(t.alice.context, t.projectId)).map((item) => item.id)).not.toContain(task.id);
  expect((await listTasks(t.alice.context, t.projectId, '?canceled=1')).map((item) => item.id)).toContain(task.id);
  expect((await (await t.alice.context.get(`/api/v1/tasks/${task.id}`)).json()).task.statusReason).toBe('정책이 바뀌어 필요 없어짐');
  expect(await reason(await patch(t.bob.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.move_not_allowed');

  await expectError(await reopen(t.carol, { reason: '다시 필요함' }), 403, 'forbidden');
  task = await changed(await reopen(t.alice, { reason: '다시 필요해짐' }));
  expect(task.status).toBe('todo');
  expect((await listTasks(t.alice.context, t.projectId)).map((item) => item.id)).toContain(task.id);
  // 이미 열려 있는 업무는 다시 열 수 없다.
  expect(await reason(await reopen(t.alice, { reason: '한 번 더' }), 400, 'invalid_request')).toBe('task.move_not_allowed');
});

test('같은 열 안에서 순서를 바꾸면 목록이 그 순서로 온다', async () => {
  const t = await team();
  const first = await createTask(t.alice.context, t.projectId, { title: '첫째' });
  const second = await createTask(t.alice.context, t.projectId, { title: '둘째' });
  const third = await createTask(t.alice.context, t.projectId, { title: '셋째' });
  const titles = async () => (await listTasks(t.dave.context, t.projectId)).map((item) => item.title);
  expect(await titles()).toEqual(['첫째', '둘째', '셋째']);

  // 셋째를 첫째 앞으로.
  await changed(await patch(t.alice.context, third, { before: first.id }));
  expect(await titles()).toEqual(['셋째', '첫째', '둘째']);
  // 첫째를 맨 끝으로.
  await changed(await patch(t.alice.context, first, { before: null }));
  expect(await titles()).toEqual(['셋째', '둘째', '첫째']);
  // 다른 프로젝트나 없는 업무 앞으로는 옮길 수 없다.
  expect(await reason(await patch(t.alice.context, { ...second, version: second.version }, { before: randomUUID() }), 400, 'invalid_request')).toBe('task.before_not_found');
});

test('보관한 프로젝트에서는 업무를 읽을 수만 있다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '보관 전 업무' });
  const project = await projectDetail(t.alice.context, t.projectId);
  expect((await write(t.alice.context, `/api/v1/projects/${t.projectId}/archive`, {}, { expectedVersion: project.version })).status()).toBe(200);

  expect((await listTasks(t.carol.context, t.projectId)).map((item) => item.id)).toEqual([task.id]);
  await expectError(await write(t.alice.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '보관 후 업무' }), 403, 'forbidden');
  await expectError(await patch(t.alice.context, task, { title: '보관 후 수정' }), 403, 'forbidden');
});

test('같은 요청 번호로 다시 등록해도 업무는 한 건만 생긴다', async () => {
  const t = await team();
  const operationId = randomUUID();
  const params = { title: '재전송된 등록' };

  const first = await write(t.alice.context, `/api/v1/projects/${t.projectId}/tasks`, params, { operationId });
  const again = await write(t.alice.context, `/api/v1/projects/${t.projectId}/tasks`, params, { operationId });
  expect([first.status(), again.status()]).toEqual([201, 201]);
  expect((await again.json()).task.id).toBe((await first.json()).task.id);
  expect(await listTasks(t.alice.context, t.projectId)).toHaveLength(1);
});

test('목록의 업무마다 내가 고칠 수 있는지 알려 준다', async () => {
  const t = await team();
  const byAlice = await createTask(t.alice.context, t.projectId, { title: '앨리스의 업무' });
  const byCarol = await createTask(t.carol.context, t.projectId, { title: '캐럴의 업무' });
  const assigned = await createTask(t.alice.context, t.projectId, { title: '캐럴이 맡은 업무', ownerId: t.carol.me.id });
  const editable = async (who: LoggedIn) =>
    Object.fromEntries((await listTasks(who.context, t.projectId)).map((task) => [task.title, task.canEdit]));

  // 소유자와 관리자는 모두, 구성원은 자기가 만들었거나 맡은 것만, 열람자는 아무것도 고치지 못한다.
  expect(await editable(t.alice)).toEqual({ '앨리스의 업무': true, '캐럴의 업무': true, '캐럴이 맡은 업무': true });
  expect(await editable(t.bob)).toEqual({ '앨리스의 업무': true, '캐럴의 업무': true, '캐럴이 맡은 업무': true });
  expect(await editable(t.carol)).toEqual({ '앨리스의 업무': false, '캐럴의 업무': true, '캐럴이 맡은 업무': true });
  expect(await editable(t.dave)).toEqual({ '앨리스의 업무': false, '캐럴의 업무': false, '캐럴이 맡은 업무': false });
  expect([byAlice.canEdit, byCarol.canEdit, assigned.canEdit]).toEqual([true, true, true]);

  // 보관한 프로젝트에서는 누구도 고치지 못한다.
  const project = await projectDetail(t.alice.context, t.projectId);
  expect((await write(t.alice.context, `/api/v1/projects/${t.projectId}/archive`, {}, { expectedVersion: project.version })).status()).toBe(200);
  expect(Object.values(await editable(t.alice))).toEqual([false, false, false]);
});
