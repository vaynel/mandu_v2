import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { apiUrl, filesDir } from './env.js';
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
  /** 지금 단계를 내가 넘길 수 있는지. */
  canAdvance: boolean;
  /** 업무 흐름도의 단계. 업무마다 하나씩 가진다. */
  steps: Array<{ key: string; label: string; shape: 'step' | 'gate'; backTo: number | null }>;
  /** 지금 있는 단계의 순서(1부터). 시작 전이면 null. */
  stepPosition: number | null;
  closedAt: string | null;
  /** 아직 끝나지 않은 선행 업무의 수. */
  waitingOn: number;
  subtasks: { total: number; open: number };
}

interface Team {
  projectId: string;
  alice: LoggedIn;
  bob: LoggedIn;
  carol: LoggedIn;
  dave: LoggedIn;
}

/** 앨리스가 소유자, 밥이 팀장, 캐럴과 데이브가 팀원인 프로젝트. */
async function team(): Promise<Team> {
  const [alice, bob, carol, dave] = await Promise.all([harness.login('alice'), harness.login('bob'), harness.login('carol'), harness.login('dave')]);
  await harness.owner.query('update mandu.users set can_create_projects = true where id = $1', [alice.userId]);
  const created = await write(alice.context, '/api/v1/projects', { name: `업무 시험 ${randomUUID().slice(0, 8)}`, timeZone: 'Asia/Seoul' });
  expect(created.status(), await created.text()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  for (const [who, role] of [[bob, 'admin'], [carol, 'member'], [dave, 'member']] as const) {
    const invited = await write(alice.context, `/api/v1/projects/${projectId}/invitations`, { accountId: who.me.id, role });
    expect(invited.status(), await invited.text()).toBe(201);
    expect((await write(who.context, `/api/v1/invitations/${(await invited.json()).invitation.id}/accept`)).status()).toBe(200);
  }
  return { projectId, alice, bob, carol, dave };
}

async function createTask(context: APIRequestContext, projectId: string, params: Record<string, unknown>): Promise<Task> {
  // 결과가 없으면 리뷰로 넘길 수 없으므로, 단계 이동을 시험하는 업무에는 미리 결과를 적어 둔다.
  const response = await write(context, `/api/v1/projects/${projectId}/tasks`, { result: '시험용 작업 결과', ...params });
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
    stepPosition: null,
    closedAt: null,
    subtasks: { total: 0, open: 0 },
  });
  // 일반 업무의 기본 흐름: 요건 확정 → 작업 → 리뷰(판단, 수정 요청이면 작업으로).
  expect(task.steps).toEqual([
    { key: 'req', label: '요건 확정', shape: 'step', backTo: null },
    { key: 'work', label: '작업', shape: 'step', backTo: null },
    { key: 'check', label: '리뷰', shape: 'gate', backTo: 2 },
  ]);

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

test('팀원은 자기가 만들었거나 맡은 업무만 고친다', async () => {
  const t = await team();
  const byAlice = await createTask(t.alice.context, t.projectId, { title: '앨리스의 업무' });
  const byCarol = await createTask(t.carol.context, t.projectId, { title: '캐럴의 업무' });

  await expectError(await patch(t.dave.context, byCarol, { title: '다른 팀원이 고침' }), 403, 'forbidden');

  await expectError(await patch(t.carol.context, byAlice, { title: '남의 업무를 고침' }), 403, 'forbidden');
  expect((await changed(await patch(t.carol.context, byCarol, { title: '캐럴이 고친 제목' }))).title).toBe('캐럴이 고친 제목');

  // 책임자로 지정되면 그 업무를 고칠 수 있다.
  const assigned = await changed(await patch(t.alice.context, byAlice, { ownerId: t.carol.me.id }));
  expect(assigned.owner).toEqual({ id: t.carol.me.id, displayName: '캐럴 시험', kind: 'human' });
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

const next = (context: APIRequestContext, task: Task) => patch(context, task, { step: 'next' });
const back = (context: APIRequestContext, task: Task) => patch(context, task, { step: 'back' });
const at = (task: Task) => (task.stepPosition === null ? null : task.steps[task.stepPosition - 1]!.key);

test('일반 업무는 책임자를 정해 시작하고, 단계를 하나씩 넘기면 칸반 열이 따라 바뀐다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '회의록 정리' });

  // 책임자 없이는 시작할 수 없고, 시작 전에는 단계를 넘길 수 없다.
  expect(await reason(await patch(t.alice.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.owner_required');
  expect(await reason(await next(t.alice.context, task), 400, 'invalid_request')).toBe('task.move_not_allowed');
  // 열을 건너뛰는 이동은 받지 않는다. 단계를 넘겨야 열이 바뀐다.
  await expectError(await patch(t.alice.context, task, { status: 'done' }), 400, 'invalid_request');

  task = await changed(await patch(t.alice.context, task, { ownerId: t.carol.me.id, status: 'active' }));
  expect([task.status, at(task)]).toEqual(['active', 'req']);
  task = await changed(await next(t.carol.context, task));
  expect([task.status, at(task)]).toEqual(['active', 'work']);
  task = await changed(await next(t.carol.context, task));
  // 리뷰 단계에 들어가면 리뷰 중 열로 간다.
  expect([task.status, at(task)]).toEqual(['review', 'check']);

  // 리뷰에서 수정 요청을 하면 작업 단계로 돌아간다.
  task = await changed(await back(t.bob.context, task));
  expect([task.status, at(task)]).toEqual(['active', 'work']);
  // 판단 단계가 아닌 곳에서는 되돌릴 수 없다.
  expect(await reason(await back(t.carol.context, task), 400, 'invalid_request')).toBe('task.move_not_allowed');

  task = await changed(await next(t.carol.context, task));
  // 일반 업무의 리뷰는 책임자 본인이 통과시킬 수 있다. 마지막 단계를 넘기면 완료다.
  task = await changed(await next(t.carol.context, task));
  expect(task.status).toBe('done');
  expect(Date.parse(task.closedAt!)).toBeGreaterThan(Date.now() - 60_000);

  // 완료한 업무는 다시 열기 전에는 옮길 수 없다.
  expect(await reason(await next(t.alice.context, task), 400, 'invalid_request')).toBe('task.move_not_allowed');
  expect(await reason(await patch(t.alice.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.move_not_allowed');
});

test('첫 단계에서는 할 일로 되돌릴 수 있고, 그 뒤에는 되돌릴 수 없다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '되돌리는 업무', ownerId: t.alice.me.id });
  task = await changed(await patch(t.alice.context, task, { status: 'active' }));
  task = await changed(await patch(t.alice.context, task, { status: 'todo' }));
  expect([task.status, task.stepPosition]).toEqual(['todo', null]);

  task = await changed(await patch(t.alice.context, task, { status: 'active' }));
  task = await changed(await next(t.alice.context, task));
  expect(await reason(await patch(t.alice.context, task, { status: 'todo' }), 400, 'invalid_request')).toBe('task.move_not_allowed');
});

test('리뷰가 필수인 업무는 일곱 단계를 거치고, 코드 리뷰와 최종 승인은 정해진 사람만 통과시킨다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '초대 만료 로직 변경', ownerId: t.carol.me.id, reviewRequired: true });
  expect(task.steps.map((step) => [step.key, step.shape, step.backTo])).toEqual([
    ['req', 'step', null],
    ['plan', 'step', null],
    ['dev', 'step', null],
    ['review', 'gate', 3],
    ['doc', 'step', null],
    ['docreview', 'gate', 5],
    ['approve', 'gate', 3],
  ]);

  task = await changed(await patch(t.carol.context, task, { status: 'active' }));
  task = await changed(await next(t.carol.context, task));
  task = await changed(await next(t.carol.context, task));
  expect([task.status, at(task)]).toEqual(['active', 'dev']);
  // 시작한 뒤에는 리뷰 필수를 바꿀 수 없다. 이미 정한 리뷰를 건너뛰는 길이 된다.
  expect(await reason(await patch(t.carol.context, task, { reviewRequired: false }), 400, 'invalid_request')).toBe('task.review_locked');

  task = await changed(await next(t.carol.context, task));
  expect([task.status, at(task)]).toEqual(['review', 'review']);
  // 책임자 본인은 자기 업무의 코드 리뷰를 통과시킬 수 없고, 목록에도 넘길 수 없다고 나온다.
  expect(await reason(await next(t.carol.context, task), 400, 'invalid_request')).toBe('task.review_by_other');
  const seenByCarol = (await listTasks(t.carol.context, t.projectId)).find((item) => item.id === task.id)!;
  const seenByBob = (await listTasks(t.bob.context, t.projectId)).find((item) => item.id === task.id)!;
  expect([seenByCarol.canAdvance, seenByBob.canAdvance]).toEqual([false, true]);

  // 수정 요청이면 개발로 돌아간다.
  task = await changed(await back(t.bob.context, task));
  expect([task.status, at(task)]).toEqual(['active', 'dev']);
  task = await changed(await next(t.carol.context, task));
  task = await changed(await next(t.bob.context, task));
  expect([task.status, at(task)]).toEqual(['review', 'doc']);
  task = await changed(await next(t.carol.context, task));
  task = await changed(await next(t.bob.context, task));
  expect(at(task)).toBe('approve');

  // 최종 승인은 소유자와 관리자만 한다. 반려하면 개발로 돌아간다.
  expect(await reason(await next(t.carol.context, task), 400, 'invalid_request')).toBe('task.approve_by_owner');
  task = await changed(await back(t.alice.context, task));
  expect([task.status, at(task)]).toEqual(['active', 'dev']);
});

test('시작 전에 리뷰 필수를 바꾸면 흐름도가 그에 맞게 바뀐다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '흐름이 바뀌는 업무' });
  expect(task.steps).toHaveLength(3);
  task = await changed(await patch(t.alice.context, task, { reviewRequired: true }));
  expect(task.steps.map((step) => step.key)).toEqual(['req', 'plan', 'dev', 'review', 'doc', 'docreview', 'approve']);
  task = await changed(await patch(t.alice.context, task, { reviewRequired: false }));
  expect(task.steps.map((step) => step.key)).toEqual(['req', 'work', 'check']);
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
  parent = await changed(await next(t.alice.context, parent));
  parent = await changed(await next(t.alice.context, parent));
  // 마지막 단계에서 완료하려 할 때 막힌다.
  expect(await reason(await next(t.alice.context, parent), 400, 'invalid_request')).toBe('task.subtasks_open');

  child = await changed(await patch(t.bob.context, child, { status: 'active' }));
  for (let step = 0; step < 3; step += 1) child = await changed(await next(t.bob.context, child));
  expect(child.status).toBe('done');
  parent = (await listTasks(t.alice.context, t.projectId)).find((item) => item.id === parent.id)!;
  expect(parent.subtasks).toEqual({ total: 1, open: 0 });
  expect((await changed(await next(t.alice.context, parent))).status).toBe('done');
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
  expect(task.closedAt).not.toBeNull();
  task = await changed(await reopen(t.alice, { reason: '다시 필요해짐' }));
  expect([task.status, task.stepPosition, task.closedAt]).toEqual(['todo', null, null]);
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

  // 소유자와 팀장은 모두, 팀원은 자기가 만들었거나 맡은 것만 고친다. 데이브는 만든 것도 맡은 것도 없다.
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

/** 리뷰 필수 업무를 코드 리뷰 단계까지 올린다. 캐럴이 책임자이고 캐럴이 리뷰를 요청한다. */
async function atCodeReview(t: Team): Promise<Task> {
  let task = await createTask(t.alice.context, t.projectId, { title: `리뷰 대기 ${randomUUID().slice(0, 6)}`, ownerId: t.carol.me.id, reviewRequired: true });
  task = await changed(await patch(t.carol.context, task, { status: 'active' }));
  for (let step = 0; step < 3; step += 1) task = await changed(await next(t.carol.context, task));
  expect(at(task)).toBe('review');
  return task;
}

test('책임자를 바꾸는 방법으로는 자기 코드 리뷰를 통과시킬 수 없다', async () => {
  const t = await team();
  let task = await atCodeReview(t);

  // 같은 요청에서 책임자를 바꾸거나 비우면서 통과시키려는 시도.
  for (const ownerId of [t.bob.me.id, null]) {
    const response = await patch(t.carol.context, task, { step: 'next', ownerId });
    expect(response.status(), await response.text()).toBe(400);
  }
  // 시작한 리뷰 필수 업무의 책임자는 소유자와 관리자만 바꾼다.
  expect(await reason(await patch(t.carol.context, task, { ownerId: t.bob.me.id }), 400, 'invalid_request')).toBe('task.owner_locked');
  expect(at((await listTasks(t.alice.context, t.projectId)).find((item) => item.id === task.id)!)).toBe('review');

  // 관리자가 책임자를 바꿔 줘도, 리뷰를 요청한 사람은 그 리뷰를 통과시킬 수 없다.
  task = await changed(await patch(t.bob.context, task, { ownerId: t.bob.me.id }));
  expect(await reason(await next(t.carol.context, task), 400, 'invalid_request')).toBe('task.review_by_other');
  // 새 책임자 본인도 통과시킬 수 없다.
  expect(await reason(await next(t.bob.context, task), 400, 'invalid_request')).toBe('task.review_by_other');
  // 책임자도 요청자도 아닌 사람이 통과시킨다.
  task = await changed(await next(t.alice.context, task));
  expect(at(task)).toBe('doc');
});

test('리뷰 필수는 맡은 사람이 끌 수 없다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '리뷰를 끄려는 업무', ownerId: t.carol.me.id, reviewRequired: true });

  expect(await reason(await patch(t.carol.context, task, { reviewRequired: false }), 400, 'invalid_request')).toBe('task.review_off_by_admin');
  expect(await reason(await patch(t.carol.context, task, { reviewRequired: false, status: 'active' }), 400, 'invalid_request')).toBe('task.review_off_by_admin');
  // 소유자와 관리자는 시작 전에 끌 수 있고, 구성원도 켜는 것은 할 수 있다.
  const off = await changed(await patch(t.bob.context, task, { reviewRequired: false }));
  expect(off.steps).toHaveLength(3);
  expect((await changed(await patch(t.carol.context, off, { reviewRequired: true }))).steps).toHaveLength(7);
});

test('남의 업무 아래에는 하위 업무를 만들 수 없다', async () => {
  const t = await team();
  const byAlice = await createTask(t.alice.context, t.projectId, { title: '앨리스의 상위 업무', ownerId: t.alice.me.id });
  const byCarol = await createTask(t.carol.context, t.projectId, { title: '캐럴의 상위 업무' });

  // 남이 끼워 넣은 필수 하위 업무가 그 업무의 완료를 막는 일이 없게 한다.
  await expectError(await write(t.carol.context, `/api/v1/projects/${t.projectId}/tasks`, { title: '끼워 넣은 하위 업무', parentId: byAlice.id }), 403, 'forbidden');
  await createTask(t.carol.context, t.projectId, { title: '내 하위 업무', parentId: byCarol.id });
  await createTask(t.bob.context, t.projectId, { title: '관리자가 넣은 하위 업무', parentId: byAlice.id });
  const parent = (await listTasks(t.alice.context, t.projectId)).find((item) => item.id === byAlice.id)!;
  expect(parent.subtasks.total).toBe(1);
});

test('고칠 수 없는 사람은 아무것도 바꾸지 않는 요청으로도 버전을 올릴 수 없다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '앨리스의 업무', ownerId: t.alice.me.id });
  await expectError(await patch(t.carol.context, task, { status: 'todo' }), 403, 'forbidden');
  task = await changed(await patch(t.alice.context, task, { status: 'active' }));
  await expectError(await patch(t.carol.context, task, { status: 'active' }), 403, 'forbidden');
  // 고칠 수 있는 사람이 보내도 바뀌는 것이 없으면 저장하지 않는다.
  expect(await reason(await patch(t.alice.context, task, { status: 'active' }), 400, 'invalid_request')).toBe('task.no_changes');
  expect((await listTasks(t.alice.context, t.projectId))[0]!.version).toBe(task.version);
});

test('끝난 업무는 고칠 수 없다고 알려 주고, 순서를 아무리 바꿔도 순서가 흐트러지지 않는다', async () => {
  const t = await team();
  let done = await createTask(t.alice.context, t.projectId, { title: '끝낼 업무', ownerId: t.alice.me.id });
  done = await changed(await patch(t.alice.context, done, { status: 'active' }));
  for (let step = 0; step < 3; step += 1) done = await changed(await next(t.alice.context, done));
  expect([done.status, done.canEdit, done.canAdvance]).toEqual(['done', false, false]);

  let a = await createTask(t.alice.context, t.projectId, { title: 'A' });
  let b = await createTask(t.alice.context, t.projectId, { title: 'B' });
  await createTask(t.alice.context, t.projectId, { title: 'C' });
  // A와 B를 번갈아 서로의 앞으로 옮긴다. 자리 값의 간격이 바닥나도 순서가 유지돼야 한다.
  for (let round = 0; round < 60; round += 1) {
    if (round % 2 === 0) b = await changed(await patch(t.alice.context, b, { before: a.id }));
    else a = await changed(await patch(t.alice.context, a, { before: b.id }));
  }
  const titles = (await listTasks(t.alice.context, t.projectId)).filter((item) => item.status === 'todo').map((item) => item.title);
  expect(titles).toEqual(['A', 'B', 'C']);
  const positions = await harness.owner.query<{ position: number }>(
    "select k.position from mandu.tasks k join mandu.projects p on p.id = k.project_id where p.public_id = $1 and k.status = 'todo'",
    [t.projectId],
  );
  expect(new Set(positions.rows.map((row) => row.position)).size).toBe(3);
});

test('형식이 어긋난 값은 서버 오류가 아니라 요청 오류로 거절한다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '형식 시험' });
  const send = (data: unknown) => t.alice.context.patch(`/api/v1/tasks/${task.id}`, { headers: { origin: apiUrl }, data });
  const update = { operationId: randomUUID(), expectedVersion: 1 };

  await expectError(await send({ update: { ...update, expectedVersion: 1e30 }, params: { title: '큰 버전' } }), 400, 'invalid_request');
  await expectError(await send({ update: { ...update, expectedVersion: 9223372036854775808 }, params: { title: '넘치는 버전' } }), 400, 'invalid_request');
  // 짝이 맞지 않는 글자 조각은 저장할 수 없다.
  const broken = await t.alice.context.patch(`/api/v1/tasks/${task.id}`, {
    headers: { origin: apiUrl, 'content-type': 'application/json' },
    data: `{"update":{"operationId":"${randomUUID()}","expectedVersion":1},"params":{"title":"\\ud800"}}`,
  });
  await expectError(broken, 400, 'invalid_request');
  expect((await listTasks(t.alice.context, t.projectId))[0]).toMatchObject({ title: '형식 시험', version: 1 });
});

type Linked = Task & { predecessors: Array<{ id: string; title: string; status: string }>; successors: Array<{ id: string; title: string; status: string }> };
const link = (context: APIRequestContext, task: { id: string; version: number }, predecessor: { id: string }, remove = false) =>
  write(context, `/api/v1/tasks/${task.id}/predecessors${remove ? '/remove' : ''}`, { taskId: predecessor.id }, { expectedVersion: task.version });
const detailOf = async (context: APIRequestContext, task: { id: string }) => (await (await context.get(`/api/v1/tasks/${task.id}`)).json()).task as Linked;

test('선행 업무가 끝나야 후속 업무를 시작할 수 있고, 서로 물리는 연결은 만들 수 없다', async () => {
  const t = await team();
  const design = await createTask(t.alice.context, t.projectId, { title: '설계', ownerId: t.alice.me.id });
  let build = await createTask(t.alice.context, t.projectId, { title: '구현', ownerId: t.alice.me.id });
  let release = await createTask(t.alice.context, t.projectId, { title: '배포', ownerId: t.alice.me.id });

  // 설계 → 구현 → 배포 순으로 잇는다.
  build = (await changed(await link(t.alice.context, build, design))) as Linked;
  release = (await changed(await link(t.alice.context, release, build))) as Linked;
  expect((await detailOf(t.alice.context, build)).predecessors.map((item) => [item.title, item.status])).toEqual([['설계', 'todo']]);
  expect((await detailOf(t.alice.context, build)).successors.map((item) => item.title)).toEqual(['배포']);
  expect(build.waitingOn).toBe(1);

  // 같은 연결, 자기 자신, 서로 물리는 연결(직접이든 여러 단계를 거치든)은 거절한다.
  expect(await reason(await link(t.alice.context, build, design), 400, 'invalid_request')).toBe('task.link_exists');
  expect(await reason(await link(t.alice.context, build, build), 400, 'invalid_request')).toBe('task.link_not_allowed');
  const designNow = await detailOf(t.alice.context, design);
  expect(await reason(await link(t.alice.context, designNow, build), 400, 'invalid_request')).toBe('task.link_cycle');
  expect(await reason(await link(t.alice.context, designNow, release), 400, 'invalid_request')).toBe('task.link_cycle');
  // 없는 업무와 다른 프로젝트의 업무는 같은 사유로 거절한다.
  const other = await team();
  const foreign = await createTask(other.alice.context, other.projectId, { title: '다른 프로젝트의 업무' });
  expect(await reason(await link(t.alice.context, designNow, foreign), 400, 'invalid_request')).toBe('task.link_not_allowed');
  expect(await reason(await link(t.alice.context, designNow, { id: randomUUID() }), 400, 'invalid_request')).toBe('task.link_not_allowed');
  // 예전 버전으로는 잇지 못한다.
  await expectError(await link(t.alice.context, { id: build.id, version: build.version - 1 }, release), 409, 'version_conflict');

  // 선행 업무가 끝나기 전에는 시작할 수 없다.
  expect(await reason(await patch(t.alice.context, build, { status: 'active' }), 400, 'invalid_request')).toBe('task.predecessors_open');
  let done = await changed(await patch(t.alice.context, designNow, { status: 'active' }));
  for (let step = 0; step < 3; step += 1) done = await changed(await next(t.alice.context, done));
  expect(done.status).toBe('done');
  build = await detailOf(t.alice.context, build);
  expect(build.waitingOn).toBe(0);
  build = (await changed(await patch(t.alice.context, build, { status: 'active' }))) as Linked;
  expect(build.status).toBe('active');
  // 이미 시작한 업무에는 선행 업무를 새로 걸 수 없다.
  const extra = await createTask(t.alice.context, t.projectId, { title: '뒤늦은 선행 업무' });
  expect(await reason(await link(t.alice.context, build, extra), 400, 'invalid_request')).toBe('task.link_after_start');
});

test('선행 업무가 취소돼도 저절로 풀리지 않고, 연결은 후속 업무를 고칠 수 있는 사람만 바꾼다', async () => {
  const t = await team();
  const first = await createTask(t.alice.context, t.projectId, { title: '먼저 할 일' });
  let second = await createTask(t.carol.context, t.projectId, { title: '캐럴의 다음 일', ownerId: t.carol.me.id });

  // 데이브는 캐럴의 업무를 고칠 수 없어 연결도 바꾸지 못한다.
  await expectError(await link(t.dave.context, second, first), 403, 'forbidden');
  second = (await changed(await link(t.carol.context, second, first))) as Linked;
  await expectError(await link(t.dave.context, second, first, true), 403, 'forbidden');

  // 선행 업무를 취소해도 후속 업무는 계속 기다린다. 책임자가 연결을 지워야 시작할 수 있다.
  const canceled = await write(t.alice.context, `/api/v1/tasks/${first.id}/cancel`, { reason: '하지 않기로 함' }, { expectedVersion: first.version });
  expect(canceled.status(), await canceled.text()).toBe(200);
  expect(await reason(await patch(t.carol.context, second, { status: 'active' }), 400, 'invalid_request')).toBe('task.predecessors_open');
  expect((await detailOf(t.carol.context, second)).predecessors.map((item) => item.status)).toEqual(['canceled']);
  // 취소한 업무는 새로 선행 업무로 걸 수 없다.
  const third = await createTask(t.carol.context, t.projectId, { title: '캐럴의 또 다른 일' });
  expect(await reason(await link(t.carol.context, third, first), 400, 'invalid_request')).toBe('task.link_not_allowed');

  second = (await changed(await link(t.carol.context, second, first, true))) as Linked;
  expect([second.waitingOn, (second as Linked).predecessors]).toEqual([0, []]);
  expect(await reason(await link(t.carol.context, second, first, true), 400, 'invalid_request')).toBe('task.link_not_allowed');
  expect((await changed(await patch(t.carol.context, second, { status: 'active' }))).status).toBe('active');
});

interface Full extends Linked {
  hold: { reason: string; by: string | null } | null;
  onHold: boolean;
  openRequests: number;
  canRequest: boolean;
  history: Array<{ version: number; by: string | null; requestedBy: string | null; changes: Record<string, { from: unknown; to: unknown }> }>;
  changeRequests: Array<{ id: string; state: string; note: string; changes: Record<string, unknown>; requestedBy: { displayName: string }; decidedBy: string | null; canDecide: boolean; canCancel: boolean }>;
}
const full = async (context: APIRequestContext, task: { id: string }) => (await detailOf(context, task)) as Full;
const act = (context: APIRequestContext, path: string, params: Record<string, unknown> = {}, version?: number) =>
  write(context, path, params, version === undefined ? undefined : { expectedVersion: version });

test('업무를 고칠 때마다 누가 무엇을 바꿨는지 버전과 함께 이력에 남는다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '처음 제목' });
  task = await changed(await patch(t.alice.context, task, { title: '고친 제목', priority: 'high', ownerId: t.carol.me.id, due: '2027-01-15' }));
  task = await changed(await patch(t.carol.context, task, { status: 'active' }));
  task = await changed(await next(t.carol.context, task));
  // 순서만 바꾼 것은 이력에 남기지 않는다.
  const other = await createTask(t.alice.context, t.projectId, { title: '다른 업무' });
  await changed(await patch(t.alice.context, other, { before: null }));

  const history = (await full(t.dave.context, task)).history;
  expect(history.map((item) => [item.version, item.by, Object.keys(item.changes).sort()])).toEqual([
    [4, '캐럴 시험', ['step']],
    [3, '캐럴 시험', ['status', 'step']],
    [2, '앨리스 시험', ['due', 'owner', 'priority', 'title']],
    [1, '앨리스 시험', ['created']],
  ]);
  expect(history[2]!.changes).toMatchObject({
    title: { from: '처음 제목', to: '고친 제목' },
    owner: { from: null, to: '캐럴 시험' },
    priority: { from: 'normal', to: 'high' },
    due: { from: null, to: '2027-01-15' },
  });
  expect(history[0]!.changes.step).toMatchObject({ from: { key: 'req' }, to: { key: 'work' } });
  expect((await full(t.alice.context, other)).history).toHaveLength(1);
  // 다른 프로젝트 사람에게는 보이지 않는다.
  const outsider = await harness.login('erin');
  expect((await outsider.context.get(`/api/v1/tasks/${task.id}`)).status()).toBe(403);
});

test('팀원은 남의 업무에 수정을 요청하고, 고칠 수 있는 사람이 승인해야 반영된다', async () => {
  const t = await team();
  let task = await createTask(t.carol.context, t.projectId, { title: '캐럴의 업무', ownerId: t.carol.me.id });
  const requests = `/api/v1/tasks/${task.id}/change-requests`;

  // 고칠 수 있는 사람은 요청하지 않고 고친다. 고칠 수 없는 팀원만 요청한다.
  expect((await full(t.carol.context, task)).canRequest).toBe(false);
  expect((await full(t.dave.context, task)).canRequest).toBe(true);
  expect(await reason(await act(t.carol.context, requests, { changes: { title: '내가 고침' } }), 400, 'invalid_request')).toBe('task.request_not_needed');
  // 요청으로 바꿀 수 없는 항목은 받지 않는다.
  for (const changes of [{}, { reviewRequired: true }, { status: 'active' }, { step: 'next' }]) {
    await expectError(await act(t.dave.context, requests, { changes }), 400, 'invalid_request');
  }

  const sent = await act(t.dave.context, requests, { changes: { title: '데이브가 제안한 제목', due: '2027-02-01' }, note: '일정에 맞춰 이름과 마감을 바꾸면 좋겠습니다' });
  expect(sent.status(), await sent.text()).toBe(201);
  let seen = await full(t.carol.context, task);
  // 요청만으로는 업무가 바뀌지 않는다.
  expect([seen.title, seen.version, seen.openRequests]).toEqual(['캐럴의 업무', task.version, 1]);
  const request = seen.changeRequests[0]!;
  expect(request).toMatchObject({ state: 'open', requestedBy: { displayName: '데이브 시험' }, canDecide: true, canCancel: false });
  expect((await full(t.dave.context, task)).changeRequests[0]).toMatchObject({ canDecide: false, canCancel: true });

  // 요청한 본인과 그 업무를 고칠 수 없는 사람은 승인할 수 없다.
  await expectError(await act(t.dave.context, `/api/v1/change-requests/${request.id}/approve`), 403, 'forbidden');
  const another = await createTask(t.alice.context, t.projectId, { title: '앨리스의 업무', ownerId: t.alice.me.id });
  await act(t.dave.context, `/api/v1/tasks/${another.id}/change-requests`, { changes: { priority: 'urgent' } });
  const onAnother = (await full(t.alice.context, another)).changeRequests[0]!;
  await expectError(await act(t.carol.context, `/api/v1/change-requests/${onAnother.id}/approve`), 403, 'forbidden');
  // 반려하면 바뀌지 않고 사유가 남는다.
  expect((await act(t.bob.context, `/api/v1/change-requests/${onAnother.id}/reject`, { note: '지금은 급하지 않습니다' })).status()).toBe(200);
  expect((await full(t.dave.context, another))).toMatchObject({ priority: 'normal', openRequests: 0 });
  expect((await full(t.dave.context, another)).changeRequests[0]).toMatchObject({ state: 'rejected', decidedBy: '밥 시험' });

  // 책임자가 승인하면 반영되고, 이력에 승인한 사람과 요청한 사람이 함께 남는다.
  const approved = await act(t.carol.context, `/api/v1/change-requests/${request.id}/approve`);
  expect(approved.status(), await approved.text()).toBe(200);
  seen = await full(t.dave.context, task);
  expect([seen.title, seen.due, seen.version, seen.openRequests]).toEqual(['데이브가 제안한 제목', '2027-02-01', task.version + 1, 0]);
  expect(seen.history[0]).toMatchObject({ by: '캐럴 시험', requestedBy: '데이브 시험', changes: { title: { from: '캐럴의 업무', to: '데이브가 제안한 제목' } } });
  // 이미 처리한 요청은 다시 처리할 수 없다.
  expect(await reason(await act(t.bob.context, `/api/v1/change-requests/${request.id}/reject`), 400, 'invalid_request')).toBe('task.request_closed');

  // 요청한 사람은 자기 요청을 거둘 수 있고, 남의 요청은 거둘 수 없다.
  await act(t.dave.context, requests, { changes: { goal: '목표를 이렇게 적으면 좋겠습니다' } });
  const mine = (await full(t.dave.context, task)).changeRequests[0]!;
  await expectError(await act(t.carol.context, `/api/v1/change-requests/${mine.id}/cancel`), 403, 'forbidden');
  expect((await act(t.dave.context, `/api/v1/change-requests/${mine.id}/cancel`)).status()).toBe(200);
  expect((await full(t.dave.context, task)).changeRequests[0]).toMatchObject({ state: 'canceled' });

  // 승인하는 사람이 직접 할 수 없는 변경은 승인으로도 들어가지 않는다(시작한 리뷰 필수 업무의 책임자 변경).
  let locked = await createTask(t.alice.context, t.projectId, { title: '리뷰 필수 업무', ownerId: t.carol.me.id, reviewRequired: true });
  locked = await changed(await patch(t.carol.context, locked, { status: 'active' }));
  await act(t.dave.context, `/api/v1/tasks/${locked.id}/change-requests`, { changes: { ownerId: t.dave.me.id } });
  const takeover = (await full(t.carol.context, locked)).changeRequests[0]!;
  expect(await reason(await act(t.carol.context, `/api/v1/change-requests/${takeover.id}/approve`), 400, 'invalid_request')).toBe('task.owner_locked');
  expect((await full(t.carol.context, locked)).owner?.id).toBe(t.carol.me.id);
});

test('보류와 삭제는 소유자와 팀장만 하고, 보류한 업무는 풀기 전까지 옮길 수 없다', async () => {
  const t = await team();
  let task = await createTask(t.carol.context, t.projectId, { title: '캐럴의 업무', ownerId: t.carol.me.id });
  task = await changed(await patch(t.carol.context, task, { status: 'active' }));

  // 팀원은 자기 업무라도 보류하거나 지울 수 없다.
  await expectError(await act(t.carol.context, `/api/v1/tasks/${task.id}/hold`, { reason: '잠시 멈춤' }, task.version), 403, 'forbidden');
  await expectError(await act(t.carol.context, `/api/v1/tasks/${task.id}/delete`, {}, task.version), 403, 'forbidden');
  expect(await reason(await act(t.bob.context, `/api/v1/tasks/${task.id}/hold`, { reason: '  ' }, task.version), 400, 'invalid_request')).toBe('task.reason_required');

  const held = await act(t.bob.context, `/api/v1/tasks/${task.id}/hold`, { reason: '요건이 바뀔 예정' }, task.version);
  expect(held.status(), await held.text()).toBe(200);
  let seen = await full(t.carol.context, task);
  expect(seen).toMatchObject({ onHold: true, canAdvance: false, hold: { reason: '요건이 바뀔 예정', by: '밥 시험' } });
  // 보류 중에는 단계를 옮길 수 없지만 내용은 고칠 수 있다.
  expect(await reason(await next(t.carol.context, seen), 400, 'invalid_request')).toBe('task.on_hold');
  expect(await reason(await patch(t.carol.context, seen, { status: 'todo' }), 400, 'invalid_request')).toBe('task.on_hold');
  seen = (await changed(await patch(t.carol.context, seen, { goal: '보류 중에 목표를 다듬음' }))) as Full;
  expect(await reason(await act(t.alice.context, `/api/v1/tasks/${task.id}/hold`, { reason: '또 보류' }, seen.version), 400, 'invalid_request')).toBe('task.move_not_allowed');

  expect((await act(t.alice.context, `/api/v1/tasks/${task.id}/unhold`, {}, seen.version)).status()).toBe(200);
  seen = await full(t.carol.context, task);
  expect([seen.onHold, seen.hold]).toEqual([false, null]);
  expect(seen.history.filter((item) => 'hold' in item.changes).map((item) => [item.by, item.changes.hold!.to])).toEqual([['앨리스 시험', null], ['밥 시험', '요건이 바뀔 예정']]);
  expect((await changed(await next(t.carol.context, seen))).status).toBe('active');

  // 삭제: 이 업무를 기다리는 업무가 있으면 지우지 못한다. 하위 업무는 함께 지운다.
  const parent = await createTask(t.alice.context, t.projectId, { title: '지울 업무' });
  const child = await createTask(t.alice.context, t.projectId, { title: '함께 지워질 하위 업무', parentId: parent.id });
  let waiter = await createTask(t.alice.context, t.projectId, { title: '기다리는 업무' });
  waiter = await changed(await link(t.alice.context, waiter, parent));
  let target = await full(t.alice.context, parent);
  expect(await reason(await act(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, target.version), 400, 'invalid_request')).toBe('task.delete_has_successors');
  await changed(await link(t.alice.context, waiter, parent, true));
  await expectError(await act(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, target.version + 1), 409, 'version_conflict');
  target = await full(t.alice.context, parent);
  expect((await act(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, target.version)).status()).toBe(200);

  expect((await listTasks(t.alice.context, t.projectId, '?canceled=1')).map((item) => item.title)).not.toContain('지울 업무');
  for (const gone of [parent, child]) expect((await t.alice.context.get(`/api/v1/tasks/${gone.id}`)).status()).toBe(403);
  const kept = await harness.owner.query<{ title: string; by: string }>(
    "select d.snapshot -> 'task' ->> 'title' as title, u.display_name as by from mandu.deleted_tasks d join mandu.users u on u.id = d.deleted_by where d.task_public_id = any($1) order by 1",
    [[parent.id, child.id]],
  );
  expect(kept.rows).toEqual([{ title: '지울 업무', by: '밥 시험' }, { title: '함께 지워질 하위 업무', by: '밥 시험' }]);
});

test('작업 결과를 적어야 리뷰로 넘길 수 있고, 결과의 변경도 이력에 남는다', async () => {
  const t = await team();
  let task = await createTask(t.alice.context, t.projectId, { title: '결과 없는 업무', ownerId: t.alice.me.id, result: '' });
  task = await changed(await patch(t.alice.context, task, { status: 'active' }));
  // 작업 단계까지는 결과 없이 넘어간다.
  task = await changed(await next(t.alice.context, task));
  expect(at(task)).toBe('work');
  // 판단 단계(리뷰)로는 결과가 있어야 넘어간다. 빈칸만 적은 것은 결과로 보지 않는다.
  expect(await reason(await next(t.alice.context, task), 400, 'invalid_request')).toBe('task.result_required');
  task = await changed(await patch(t.alice.context, task, { result: '   ' }));
  expect(await reason(await next(t.alice.context, task), 400, 'invalid_request')).toBe('task.result_required');
  const result = '[바로 가서 보기]\nhttps://dev2.example/projects/1\n\n[잰 값]\n  열      개수\n  할 일    16';
  // 결과를 적으면서 같은 요청으로 넘길 수도 있다.
  task = await changed(await patch(t.alice.context, task, { result, step: 'next' }));
  expect(at(task)).toBe('check');
  const seen = await full(t.bob.context, task);
  expect((seen as unknown as { result: string }).result).toBe(result);
  expect(seen.history[0]!.changes.result).toEqual({ from: '   ', to: result });
  // 너무 긴 결과는 받지 않는다.
  await expectError(await patch(t.alice.context, seen, { result: 'x'.repeat(20001) }), 400, 'invalid_request');
});

/** 가장 작은 PNG 한 장(1×1). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const upload = (context: APIRequestContext, task: { id: string }, bytes: Buffer, type: string, name = '화면.png') =>
  context.post(`/api/v1/tasks/${task.id}/files?name=${encodeURIComponent(name)}`, { headers: { origin: apiUrl, 'content-type': type }, data: bytes });
type WithFiles = Full & { files: Array<{ id: string; name: string; contentType: string; size: number; uploadedBy: string; canRemove: boolean }>; canAttach: boolean };

test('업무에 화면 그림을 붙이고, 그 프로젝트의 구성원만 볼 수 있다', async () => {
  const t = await team();
  const task = await createTask(t.carol.context, t.projectId, { title: '그림을 붙일 업무', ownerId: t.carol.me.id });

  // 그 업무를 고칠 수 있는 사람만 붙인다.
  await expectError(await upload(t.dave.context, task, PNG, 'image/png'), 403, 'forbidden');
  // 프로젝트 밖의 사람과 없는 업무는 같은 오류로 거절한다. 저장소에 쓰기 전에 DB가 판단한다(쓰지 않는 것은 단위 시험에서 확인).
  const stranger = await harness.login('erin');
  await expectError(await upload(stranger.context, task, PNG, 'image/png'), 403, 'forbidden');
  await expectError(await upload(t.carol.context, { id: randomUUID() }, PNG, 'image/png'), 403, 'forbidden');
  expect((await harness.owner.query('select 1 from mandu.task_files f join mandu.tasks k on k.id = f.task_id where k.public_id = $1', [task.id])).rowCount).toBe(0);
  const added = await upload(t.carol.context, task, PNG, 'image/png', '이전 화면.png');
  expect(added.status(), await added.text()).toBe(201);
  const detail = (await added.json()).task as WithFiles;
  expect(detail.files).toHaveLength(1);
  expect(detail.files[0]).toMatchObject({ name: '이전 화면.png', contentType: 'image/png', size: PNG.length, uploadedBy: '캐럴 시험', canRemove: true });
  expect([detail.canAttach, ((await full(t.dave.context, task)) as WithFiles).canAttach]).toEqual([true, false]);
  // 붙인 것이 수정 이력에 남는다.
  expect(detail.history[0]!.changes.file).toEqual({ from: null, to: '이전 화면.png' });

  // 구성원은 볼 수 있고, 내려올 때 저장하지 않게 하고 안에서 아무것도 실행하지 못하게 막는다.
  const file = detail.files[0]!;
  const seen = await t.dave.context.get(`/api/v1/files/${file.id}`);
  expect(seen.status()).toBe(200);
  expect(Buffer.compare(await seen.body(), PNG)).toBe(0);
  expect(seen.headers()).toMatchObject({
    'content-type': 'image/png',
    'cache-control': 'private, no-store',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
  });
  expect(seen.headers()['content-disposition']).toBe(`inline; filename*=UTF-8''${encodeURIComponent('이전 화면.png')}`);

  // 다른 프로젝트 사람과 로그인하지 않은 사람에게는 없는 파일과 같다.
  const outsider = stranger;
  await expectError(await outsider.context.get(`/api/v1/files/${file.id}`), 403, 'forbidden');
  await expectError(await outsider.context.get(`/api/v1/files/${randomUUID()}`), 403, 'forbidden');
  expect((await (await harness.newContext()).get(`/api/v1/files/${file.id}`)).status()).toBe(401);

  // 프로젝트에서 빠지면 바로 볼 수 없다.
  const project = await (await t.alice.context.get(`/api/v1/projects/${t.projectId}`)).json();
  expect((await write(t.alice.context, `/api/v1/projects/${t.projectId}/members/${t.dave.me.id}/remove`, {}, { expectedVersion: project.project.version })).status()).toBe(200);
  await expectError(await t.dave.context.get(`/api/v1/files/${file.id}`), 403, 'forbidden');

  // 올린 사람이나 그 업무를 고칠 수 있는 사람이 뗀다. 뗀 뒤에는 내려받을 수 없다.
  await expectError(await write(outsider.context, `/api/v1/files/${file.id}/remove`), 403, 'forbidden');
  const removed = await write(t.bob.context, `/api/v1/files/${file.id}/remove`);
  expect(removed.status(), await removed.text()).toBe(200);
  expect(((await removed.json()).task as WithFiles).files).toEqual([]);
  expect(JSON.stringify(await removed.json())).not.toContain('storageKey');
  await expectError(await t.carol.context.get(`/api/v1/files/${file.id}`), 403, 'forbidden');
});

/** 업무에 붙은 그림의 내용이 저장소의 어디에 있는지. 열쇠는 DB에만 있어 소유 계정으로 읽는다. */
async function storedPaths(taskIds: string[]): Promise<string[]> {
  const { rows } = await harness.owner.query<{ key: string }>(
    'select f.storage_key::text as key from mandu.task_files f join mandu.tasks k on k.id = f.task_id where k.public_id = any($1) order by f.id',
    [taskIds],
  );
  return rows.map((row) => join(filesDir, row.key.slice(0, 2), row.key));
}

test('업무를 지우거나 그림을 떼면 저장소의 내용도 지운다', async () => {
  const t = await team();
  const parent = await createTask(t.alice.context, t.projectId, { title: '그림과 함께 지울 업무' });
  const child = await createTask(t.alice.context, t.projectId, { title: '그림이 붙은 하위 업무', parentId: parent.id });
  const other = await createTask(t.alice.context, t.projectId, { title: '남는 업무' });
  // 같은 내용을 세 업무에 붙인다. 내용이 같아도 저장소에는 파일마다 따로 둔다.
  for (const [task, name] of [[parent, '가.png'], [parent, '나.png'], [child, '다.png'], [other, '라.png']] as const) {
    expect((await upload(t.alice.context, task, PNG, 'image/png', name)).status()).toBe(201);
  }
  const doomed = await storedPaths([parent.id, child.id]);
  const kept = await storedPaths([other.id]);
  expect(doomed).toHaveLength(3);
  expect(new Set([...doomed, ...kept]).size).toBe(4);
  expect([...doomed, ...kept].map((path) => existsSync(path))).toEqual([true, true, true, true]);

  // 거절된 삭제는 저장소를 건드리지 않는다.
  let target = await full(t.alice.context, parent);
  await expectError(await act(t.carol.context, `/api/v1/tasks/${parent.id}/delete`, {}, target.version), 403, 'forbidden');
  await expectError(await act(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, target.version + 1), 409, 'version_conflict');
  expect(doomed.map((path) => existsSync(path))).toEqual([true, true, true]);

  // 그림을 떼면 그 내용만 지운다.
  const first = (target as WithFiles).files[0]!;
  expect((await write(t.alice.context, `/api/v1/files/${first.id}/remove`)).status()).toBe(200);
  expect(doomed.map((path) => existsSync(path))).toEqual([false, true, true]);

  // 업무를 지우면 그 업무와 하위 업무에 붙어 있던 내용을 지운다. 응답에는 저장소의 열쇠를 싣지 않는다.
  target = await full(t.alice.context, parent);
  const operationId = randomUUID();
  const removed = await write(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, { expectedVersion: target.version, operationId });
  expect(removed.status(), await removed.text()).toBe(200);
  expect(await removed.json()).toEqual({});
  expect(doomed.map((path) => existsSync(path))).toEqual([false, false, false]);
  // 같은 요청을 다시 보내도 같은 답이고, 다른 업무의 내용은 그대로다.
  expect((await write(t.bob.context, `/api/v1/tasks/${parent.id}/delete`, {}, { expectedVersion: target.version, operationId })).status()).toBe(200);
  expect(kept.map((path) => existsSync(path))).toEqual([true]);
  expect((await t.alice.context.get(`/api/v1/files/${((await full(t.alice.context, other)) as WithFiles).files[0]!.id}`)).status()).toBe(200);
});

test('그림이 아닌 내용, 형식을 속인 내용, 너무 큰 내용은 받지 않는다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '올리기 시험' });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = Buffer.from('<!doctype html><script>alert(1)</script>');

  // 말한 형식과 실제 내용이 다르면 거절한다.
  expect(await reason(await upload(t.alice.context, task, html, 'image/png'), 400, 'invalid_request')).toBe('file.type_not_allowed');
  expect(await reason(await upload(t.alice.context, task, PNG, 'image/jpeg'), 400, 'invalid_request')).toBe('file.type_not_allowed');
  // 스크립트를 담을 수 있는 형식은 받는 형식이 아니다.
  for (const [bytes, type] of [[svg, 'image/svg+xml'], [html, 'text/html'], [PNG, 'application/octet-stream']] as const) {
    const response = await upload(t.alice.context, task, bytes, type);
    expect([400, 415], `${type} ${await response.text()}`).toContain(response.status());
  }
  // 그림 형식의 본문은 그림을 올리는 경로에서만 받는다. 다른 경로에 그림이라고 말하고 1MB를 보내면 읽지 않고 거절한다.
  const elsewhere = await t.alice.context.post(`/api/v1/projects/${t.projectId}/tasks`, {
    headers: { origin: apiUrl, 'content-type': 'image/png' },
    data: Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]),
  });
  await expectError(elsewhere, 415, 'invalid_request');
  // 5MB를 넘으면 거절한다.
  const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
  // 서버는 크기만 보고 본문을 다 받기 전에 거절하고 연결을 닫는다. 보내는 쪽이 아직 쓰는 중이면 응답 대신 끊긴 연결을 만난다.
  // 둘 다 거절이다. 붙지 않았는지는 아래에서 파일 수로 확인한다.
  const refused = await upload(t.alice.context, task, big, 'image/png').then(
    (response) => response.status(),
    (error: Error) => (/EPIPE|ECONNRESET/.test(error.message) ? 413 : Promise.reject(error)),
  );
  expect(refused).toBe(413);
  // 이름의 폴더 구분자는 지우고 저장 경로에는 쓰지 않는다.
  const named = await upload(t.alice.context, task, PNG, 'image/png', '../../etc/passwd\n.png');
  expect(named.status(), await named.text()).toBe(201);
  const files = ((await named.json()).task as WithFiles).files;
  expect(files.map((file) => file.name)).toEqual(['.. .. etc passwd .png']);
  // 거절한 것은 하나도 붙지 않았다.
  expect(files).toHaveLength(1);

  // 끝난 업무에는 붙일 수 없고, 한 업무에 20장까지만 붙인다.
  for (let count = 1; count < 20; count += 1) expect((await upload(t.alice.context, task, PNG, 'image/png', `${count}.png`)).status()).toBe(201);
  expect(await reason(await upload(t.alice.context, task, PNG, 'image/png', '21.png'), 400, 'invalid_request')).toBe('file.too_many');
});

const editFlow = (who: LoggedIn, task: Task, steps: Task['steps'], operationId = randomUUID()) =>
  write(who.context, `/api/v1/tasks/${task.id}/flow`, { steps }, { expectedVersion: task.version, operationId });

test('업무 흐름 편집은 같은 요청을 한 번만 반영하고 카드, 이력과 실제 되돌림이 일치한다', async () => {
  const t = await team();
  const task = await createTask(t.carol.context, t.projectId, { title: '배송', ownerId: t.carol.me.id });
  const extra = { key: randomUUID(), label: '재고 확인', shape: 'step' as const, backTo: null };
  const gate = { key: randomUUID(), label: '출고 판단', shape: 'gate' as const, backTo: 1 };
  const steps = [extra, { ...task.steps[1]!, label: '포장' }, gate, { ...task.steps[2]!, backTo: 2 }];
  await expectError(await editFlow(t.dave, task, steps), 403, 'forbidden');
  const op = randomUUID();
  const saved = await changed(await editFlow(t.carol, task, steps, op));
  expect(await changed(await editFlow(t.carol, task, steps, op))).toEqual(saved);
  await expectError(await editFlow(t.carol, task, steps), 409, 'version_conflict');
  expect(saved.steps).toEqual(steps);
  expect((await listTasks(t.alice.context, t.projectId))[0]?.steps).toEqual(steps);
  expect((await full(t.alice.context, task)).history[0]?.changes.flow).toEqual({ from: task.steps, to: steps });
  const started = await changed(await patch(t.carol.context, saved, { status: 'active' }));
  const review = await changed(await next(t.carol.context, await changed(await next(t.carol.context, started))));
  expect(review.status).toBe('review');
  expect(await changed(await back(t.bob.context, review))).toMatchObject({ status: 'active', stepPosition: 1 });
});

test('업무 흐름 편집에서 앞쪽 작업으로만 돌려보내고 필수 판단의 역할과 순서를 유지한다', async () => {
  const t = await team();
  const task = await createTask(t.alice.context, t.projectId, { title: '결제', reviewRequired: true });
  const steps = task.steps;
  for (const invalid of [
    steps.slice(0,-1), steps.filter(s => s.key !== 'review'), [...steps, { ...steps[3]!, key: randomUUID(), label: '추가' }],
    steps.map(s => s.key === 'review' ? { ...s, shape: 'step' as const, backTo: null } : s),
    steps.map(s => s.key === 'approve' ? { ...s, backTo: 4 } : s),
    steps.map(s => s.key === 'review' ? { ...s, backTo: 5 } : s),
    steps.map(s => s.key === 'doc' ? { ...s, key: 'dev' } : s),
    steps.map(s => s.key === 'doc' ? { ...s, label: '   ' } : s),
    steps.map(s => s.key === 'doc' ? { ...s, label: '개발\u200b' } : s),
  ]) await expectError(await editFlow(t.alice, task, invalid), 400, 'invalid_request');
  expect((await full(t.alice.context, task)).steps).toEqual(steps);
});

test('업무 흐름 편집은 시작 뒤 남은 단계만 제안하고 다른 사람이 승인하며 낡은 변경안은 거절한다', async () => {
  const t = await team();
  const initial = await createTask(t.carol.context, t.projectId, { title: '출고', ownerId: t.carol.me.id });
  const task = await changed(await patch(t.carol.context, initial, { status: 'active' }));
  const rename = (index: number, label: string) => task.steps.map((s,i) => i===index ? { ...s, label } : s);
  expect(await reason(await editFlow(t.carol, task, rename(0, '바뀐 단계')),400,'invalid_request')).toBe('task.flow_locked');
  for (const name of ['상자 포장', '포장 확인']) {
    const proposed = await changed(await editFlow(t.carol, task, rename(1, name)));
    expect(proposed.steps).toEqual(task.steps);
    expect(proposed.version).toBe(task.version);
  }
  const [newer,older] = (await full(t.bob.context, task)).changeRequests;
  const approve = (who: LoggedIn, id: string) => act(who.context, `/api/v1/change-requests/${id}/approve`);
  await expectError(await approve(t.carol, newer!.id),403,'forbidden');
  await expectError(await approve(t.dave, newer!.id),403,'forbidden');
  expect(await changed(await approve(t.bob, newer!.id))).toMatchObject({ steps: rename(1,'포장 확인'), stepPosition: 1 });
  expect(await reason(await approve(t.bob, older!.id),400,'invalid_request')).toBe('task.flow_stale');
  expect((await full(t.alice.context,task)).history[0]).toMatchObject({ by: '밥 시험', requestedBy: '캐럴 시험' });
});

test('업무 흐름 편집 권한이 없거나 보관과 완료로 잠기면 단계, 요청과 이력이 그대로다', async () => {
  const t = await team();
  const outsider = await harness.login('erin');
  const task = await createTask(t.carol.context, t.projectId, { title: '바꾸지 않을 업무', ownerId: t.carol.me.id });
  const steps = task.steps.map(s => s.key === 'work' ? { ...s, label: '상자 포장' } : s);
  const original = await full(t.alice.context, task);
  await expectError(await act(await harness.newContext(), `/api/v1/tasks/${task.id}/flow`, { steps }, task.version), 401, 'unauthenticated');
  await expectError(await editFlow(outsider, task, steps), 403, 'forbidden');
  await expectError(await editFlow(t.dave, task, steps), 403, 'forbidden');
  expect(await full(t.alice.context, task)).toEqual(original);
  let done = await changed(await patch(t.carol.context, task, { status: 'active' }));
  for (let n = 0; n < 3; n++) done = await changed(await next(t.carol.context, done));
  const closed = await full(t.alice.context, done);
  expect(closed.status).toBe('done');
  expect(await reason(await editFlow(t.carol, done, steps), 400, 'invalid_request')).toBe('task.move_not_allowed');
  expect(await full(t.alice.context, done)).toEqual(closed);
  const other = await createTask(t.carol.context, t.projectId, { title: '보관할 업무' });
  const project = await projectDetail(t.alice.context, t.projectId);
  expect((await act(t.alice.context, `/api/v1/projects/${t.projectId}/archive`, {}, project.version)).status()).toBe(200);
  const archived = await full(t.alice.context, other);
  await expectError(await editFlow(t.alice, other, steps), 403, 'forbidden');
  expect(await full(t.alice.context, other)).toEqual(archived);
});

test('업무 흐름 편집에서 첫 단계로 되돌린 뒤에도 지난 판단과 시작 기록을 지킨다', async () => {
  const t = await team();
  const task = await createTask(t.carol.context, t.projectId, { title: '반려된 업무', ownerId: t.carol.me.id });
  const changedFlow = await changed(await editFlow(t.carol, task, task.steps.map(s => s.shape === 'gate' ? { ...s, backTo: 1 } : s)));
  let current = await changed(await patch(t.carol.context, changedFlow, { status: 'active' }));
  for (let n = 0; n < 2; n++) current = await changed(await next(t.carol.context, current));
  const returned = await changed(await back(t.bob.context, current));
  expect(returned.stepPosition).toBe(1);
  const revised = returned.steps.map(s => s.key === 'work' ? { ...s, label: '새 단계' } : s);
  expect(await reason(await editFlow(t.carol, returned, revised), 400, 'invalid_request')).toBe('task.flow_locked');
  expect(await reason(await patch(t.carol.context, returned, { status: 'todo' }),400,'invalid_request')).toBe('task.flow_locked');
  expect(await full(t.alice.context, returned)).toMatchObject({ version: returned.version, flowLocked: 3, steps: returned.steps, openRequests: 0 });
});

test('단계 편집을 도입하기 전의 업무 등록 응답도 같은 요청 번호로 다시 받는다', async () => {
  const t = await team();
  const operationId = randomUUID();
  const path = `/api/v1/projects/${t.projectId}/tasks`;
  const create = () => write(t.alice.context, path, { title: '이전 응답' }, { operationId });
  const first = await create();
  expect(first.status()).toBe(201);
  await harness.owner.query("update mandu.operations set result=result #- '{body,task,flowLocked}' where user_id=$1 and operation_id=$2", [t.alice.userId, operationId]);
  const repeated = await create();
  expect(repeated.status(), await repeated.text()).toBe(201);
  expect((await repeated.json()).task.id).toBe((await first.json()).task.id);
  expect(await listTasks(t.alice.context,t.projectId)).toHaveLength(1);
});
