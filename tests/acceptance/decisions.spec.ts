import { notices, markRead } from './notifications.js';
import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { createPool, type Pool } from '@mandu/db';
import { apiServerEnv, apiUrl, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, projectDetail, write } from './http.js';

/* 내 결정함. 내가 처리할 리뷰와 수정 요청이 참여 중인 모든 프로젝트에서 모이는지,
   업무 상세가 알려 주는 것(통과시킬 수 있는지, 승인할 수 있는지)과 어긋나지 않는지,
   내가 넘겼거나 내가 책임자인 리뷰는 넘길 수 있어도 모이지 않는지,
   구성원이 아닌 프로젝트와 보관한 프로젝트의 것은 나오지 않는지 확인한다.
   한 사람의 결정함 전체를 보므로, 다른 시험과 함께 쓰는 계정 대신 이 시험만 쓰는 계정을 만든다. */

let owner: Pool;
const contexts: APIRequestContext[] = [];

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
});

test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await owner.end();
});

interface Person {
  user: SeededUser;
  context: APIRequestContext;
}

interface Item {
  id: string;
  project: { id: string; name: string };
  task: { id: string; title: string; parentTitle: string | null };
  step: { key: string; label: string } | null;
  owner: { id: string; displayName: string } | null;
  by: { id: string; displayName: string } | null;
  at: string;
}

interface Group {
  total: number;
  items: Item[];
}

interface Decisions {
  review: Group;
  request: Group;
  sent: Group;
}

interface Task {
  id: string;
  title: string;
  version: number;
  status: string;
  stepPosition: number | null;
  steps: Array<{ key: string; shape: 'step' | 'gate' }>;
  canAdvance: boolean;
  changeRequests: Array<{ id: string; state: string; canDecide: boolean; canCancel: boolean }>;
}

async function person(label: string): Promise<Person> {
  const user = await addSignedInUser(owner, label, apiServerEnv.MANDU_SESSION_SECRET!);
  const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } });
  contexts.push(context);
  return { user, context };
}

interface Team {
  project: SeededProject;
  /** 소유자. */
  lead: Person;
  /** 팀장. */
  bob: Person;
  /** 팀원. */
  carol: Person;
  dave: Person;
}

async function team(name = '결정함 시험'): Promise<Team> {
  const [lead, bob, carol, dave] = await Promise.all([person('소유자'), person('팀장'), person('팀원 캐럴'), person('팀원 데이브')]);
  const project = await addProject(owner, `${name} ${randomUUID().slice(0, 8)}`, lead.user.id, { [bob.user.id]: 'admin', [carol.user.id]: 'member', [dave.user.id]: 'member' });
  return { project, lead, bob, carol, dave };
}

async function createTask(who: Person, project: SeededProject, params: Record<string, unknown>): Promise<Task> {
  const response = await write(who.context, `/api/v1/projects/${project.publicId}/tasks`, { result: '시험용 작업 결과', ...params });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as Task;
}

async function changed(response: APIResponse): Promise<Task> {
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).task as Task;
}

function patch(who: Person, task: { id: string; version: number }, params: Record<string, unknown>): Promise<APIResponse> {
  return who.context.patch(`/api/v1/tasks/${task.id}`, {
    headers: { origin: apiUrl },
    data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params },
  });
}

async function detail(who: Person, taskId: string): Promise<Task> {
  const response = await who.context.get(`/api/v1/tasks/${taskId}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).task as Task;
}

/** 업무를 시작해 첫 판단 단계(리뷰)까지 넘긴다. */
async function toReview(who: Person, task: Task): Promise<Task> {
  let current = await changed(await patch(who, task, { status: 'active' }));
  while (current.steps[current.stepPosition! - 1]!.shape !== 'gate') current = await changed(await patch(who, current, { step: 'next' }));
  return current;
}

async function askChange(who: Person, task: Task, changes: Record<string, unknown>): Promise<void> {
  const response = await write(who.context, `/api/v1/tasks/${task.id}/change-requests`, { changes, note: '시험 요청' });
  expect(response.status(), await response.text()).toBe(201);
}

async function decisions(who: Person): Promise<Decisions> {
  const response = await who.context.get('/api/v1/decisions');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).decisions as Decisions;
}

async function count(who: Person): Promise<number> {
  const response = await who.context.get('/api/v1/decisions/count');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).count as number;
}

const titles = (group: Group) => group.items.map((item) => item.task.title);

test('팀원이 리뷰로 넘긴 업무는 통과시킬 수 있는 사람의 결정함에만 나오고, 통과시키면 사라진다', async () => {
  const t = await team();
  // 리뷰가 필수인 업무의 코드 리뷰는 책임자도, 리뷰를 요청한 사람도 통과시킬 수 없다.
  let task = await createTask(t.lead, t.project, { title: '로그인 만료 처리', ownerId: t.carol.user.publicId, reviewRequired: true });
  expect((await decisions(t.bob)).review.total).toBe(0);
  task = await toReview(t.carol, task);

  const mine = await decisions(t.bob);
  expect(mine.review.total).toBe(1);
  expect(mine.review.items[0]).toMatchObject({
    id: task.id,
    project: { id: t.project.publicId, name: t.project.name },
    task: { id: task.id, title: '로그인 만료 처리', parentTitle: null },
    step: { key: 'review' },
    owner: { id: t.carol.user.publicId, displayName: t.carol.user.displayName },
    by: { id: t.carol.user.publicId, displayName: t.carol.user.displayName },
  });
  expect(Date.now() - Date.parse(mine.review.items[0]!.at)).toBeLessThan(60_000);
  expect([mine.request.total, mine.sent.total, await count(t.bob)]).toEqual([0, 0, 1]);
  // 내부 번호와 이메일은 나가지 않는다.
  expect(Object.keys(mine.review.items[0]!).sort()).toEqual(['at', 'by', 'id', 'owner', 'project', 'step', 'task']);

  // 책임자 본인의 결정함에는 나오지 않는다. 열어 봐도 통과 단추가 없다.
  expect([(await decisions(t.carol)).review.total, await count(t.carol)]).toEqual([0, 0]);
  expect((await detail(t.carol, task.id)).canAdvance).toBe(false);
  // 책임자도 요청한 사람도 아닌 팀원은 코드 리뷰를 통과시킬 수 있으므로 그 사람의 결정함에도 나온다.
  expect(titles((await decisions(t.dave)).review)).toEqual(['로그인 만료 처리']);

  // 결정함에 나온 업무는 실제로 통과시킬 수 있다. 통과시키면 모두의 결정함에서 사라진다.
  expect((await detail(t.bob, task.id)).canAdvance).toBe(true);
  task = await changed(await patch(t.bob, task, { step: 'next' }));
  expect(task.steps[task.stepPosition! - 1]!.key).toBe('doc');
  expect([await count(t.bob), await count(t.dave), (await decisions(t.bob)).review.total]).toEqual([0, 0, 0]);

  // 최종 승인은 소유자와 팀장만 한다. 그 단계에서는 팀원의 결정함에 나오지 않는다.
  task = await changed(await patch(t.carol, task, { step: 'next' }));
  task = await changed(await patch(t.dave, task, { step: 'next' }));
  expect(task.steps[task.stepPosition! - 1]!.key).toBe('approve');
  expect([await count(t.lead), await count(t.bob), await count(t.carol), await count(t.dave)]).toEqual([1, 1, 0, 0]);
  expect((await decisions(t.lead)).review.items[0]).toMatchObject({ step: { key: 'approve' }, by: { id: t.dave.user.publicId } });
});

test('하위 업무의 리뷰와 할 일 상태인 업무의 수정 요청도 결정함에 나온다', async () => {
  const t = await team();
  const parent = await createTask(t.lead, t.project, { title: '결제 화면 개편', ownerId: t.carol.user.publicId });
  let child = await createTask(t.carol, t.project, { title: '금액 표시 고치기', parentId: parent.id, ownerId: t.carol.user.publicId, reviewRequired: true });
  child = await toReview(t.carol, child);
  // 상위 업무는 할 일 그대로다. 칸반의 리뷰 열에는 하위 업무가 따로 나오지 않는다.
  expect((await detail(t.lead, parent.id)).status).toBe('todo');
  expect((await decisions(t.lead)).review.items).toMatchObject([{ task: { id: child.id, title: '금액 표시 고치기', parentTitle: '결제 화면 개편' }, step: { key: 'review' } }]);

  // 고칠 수 없는 팀원이 시작하지 않은 업무에 수정을 요청한다.
  await askChange(t.dave, parent, { title: '결제 화면 전면 개편' });
  const request = (await detail(t.carol, parent.id)).changeRequests[0]!;
  expect(request.canDecide).toBe(true);
  // 책임자, 팀장과 소유자는 승인할 수 있으므로 셋의 결정함에 나온다.
  for (const who of [t.carol, t.bob, t.lead]) {
    const mine = await decisions(who);
    expect(mine.request.items).toMatchObject([
      { id: request.id, task: { id: parent.id, title: '결제 화면 개편', parentTitle: null }, step: null, by: { id: t.dave.user.publicId }, owner: { id: t.carol.user.publicId } },
    ]);
  }
  expect([await count(t.carol), await count(t.bob), await count(t.lead)]).toEqual([1, 2, 2]);

  // 올린 사람에게는 "답을 기다리는 것"으로만 나오고 개수에는 들어가지 않는다.
  const sent = await decisions(t.dave);
  expect([sent.request.total, titles(sent.sent)]).toEqual([0, ['결제 화면 개편']]);
  // 데이브는 하위 업무의 코드 리뷰를 통과시킬 수 있어 그 한 건만 센다.
  expect(await count(t.dave)).toBe(1);

  // 승인하면 처리할 사람들의 결정함과 올린 사람의 "답을 기다리는 것"에서 모두 사라진다.
  expect((await write(t.carol.context, `/api/v1/change-requests/${request.id}/approve`)).status()).toBe(200);
  expect([await count(t.carol), await count(t.bob), (await decisions(t.dave)).sent.total]).toEqual([0, 1, 0]);

  // 반려하거나 거둔 요청도 남지 않는다.
  const renamed = await detail(t.dave, parent.id);
  await askChange(t.dave, renamed, { priority: 'high' });
  await askChange(t.dave, renamed, { priority: 'urgent' });
  const [second, first] = (await detail(t.carol, parent.id)).changeRequests.filter((item) => item.state === 'open');
  expect((await decisions(t.carol)).request.items.map((item) => item.id)).toEqual([first!.id, second!.id]);
  expect((await write(t.carol.context, `/api/v1/change-requests/${first!.id}/reject`)).status()).toBe(200);
  expect((await write(t.dave.context, `/api/v1/change-requests/${second!.id}/cancel`)).status()).toBe(200);
  expect([(await decisions(t.carol)).request.total, (await decisions(t.dave)).sent.total]).toEqual([0, 0]);
});

test('리뷰 필수가 아닌 업무를 리뷰로 넘기면 넘긴 본인과 책임자의 결정함에는 없고 다른 구성원에게만 나온다', async () => {
  const t = await team();
  // 데이브가 만들어 캐럴에게 맡긴 일반 업무. 만든 사람도 단계를 넘길 수 있으므로 넘긴 사람과 책임자가 다르다.
  let task = await createTask(t.dave, t.project, { title: '안내 문구 다듬기', ownerId: t.carol.user.publicId });
  task = await toReview(t.dave, task);
  expect(task.steps[task.stepPosition! - 1]).toMatchObject({ key: 'check', shape: 'gate' });

  // 넘긴 본인과 책임자의 결정함과 개수에는 없다.
  for (const who of [t.dave, t.carol]) {
    expect([titles((await decisions(who)).review), await count(who)], who.user.displayName).toEqual([[], 0]);
  }
  // 다른 구성원에게는 있고, 누가 넘겼는지와 책임자가 함께 나온다.
  for (const who of [t.lead, t.bob]) {
    const mine = await decisions(who);
    expect(mine.review.items, who.user.displayName).toMatchObject([{ id: task.id, owner: { id: t.carol.user.publicId }, by: { id: t.dave.user.publicId } }]);
    expect(await count(who)).toBe(1);
  }
  // 권한은 그대로다. 넘긴 본인과 책임자도 업무 상세에서는 통과시킬 수 있다고 나온다.
  expect([(await detail(t.dave, task.id)).canAdvance, (await detail(t.carol, task.id)).canAdvance]).toEqual([true, true]);

  // 되돌린 뒤 책임자가 다시 넘기면 넘긴 사람이 바뀐다. 처음 넘겼던 데이브는 이제 다른 구성원이므로 데이브에게 나온다.
  task = await changed(await patch(t.bob, task, { step: 'back' }));
  expect([await count(t.lead), await count(t.bob), await count(t.carol), await count(t.dave)]).toEqual([0, 0, 0, 0]);
  task = await changed(await patch(t.carol, task, { step: 'next' }));
  expect((await decisions(t.dave)).review.items).toMatchObject([{ id: task.id, by: { id: t.carol.user.publicId } }]);
  expect([await count(t.lead), await count(t.bob), await count(t.carol), await count(t.dave)]).toEqual([1, 1, 0, 1]);

  // 리뷰 필수 업무는 전과 같다. 책임자와 넘긴 사람은 통과시킬 수도 없고 결정함에도 없다.
  const strict = await toReview(t.dave, await createTask(t.dave, t.project, { title: '결제 금액 검증', ownerId: t.carol.user.publicId, reviewRequired: true }));
  expect([(await detail(t.dave, strict.id)).canAdvance, (await detail(t.carol, strict.id)).canAdvance]).toEqual([false, false]);
  expect([await count(t.lead), await count(t.bob), await count(t.carol), await count(t.dave)]).toEqual([2, 2, 0, 1]);
  expect(titles((await decisions(t.bob)).review)).toEqual(['안내 문구 다듬기', '결제 금액 검증']);

  // 결정함에 없어도 책임자 본인이 일반 업무의 리뷰를 실제로 통과시킬 수 있다. 통과시키면 모두에게서 사라진다.
  task = await changed(await patch(t.carol, task, { step: 'next' }));
  expect(task.status).toBe('done');
  expect([await count(t.lead), await count(t.bob), await count(t.carol), await count(t.dave)]).toEqual([1, 1, 0, 0]);
});

test('결정함의 리뷰는 업무 상세가 넘길 수 있다고 알려 주는 것에서 내가 책임자이거나 넘긴 것을 뺀 것과 같고, 수정 요청은 그대로 같다', async () => {
  const t = await team();
  // 여러 상태의 업무를 섞어 둔다.
  const plain = await toReview(t.carol, await createTask(t.carol, t.project, { title: '일반 업무의 리뷰', ownerId: t.carol.user.publicId }));
  const strict = await toReview(t.dave, await createTask(t.lead, t.project, { title: '리뷰 필수 업무의 코드 리뷰', ownerId: t.dave.user.publicId, reviewRequired: true }));
  const working = await changed(await patch(t.carol, await createTask(t.carol, t.project, { title: '작업 중인 업무', ownerId: t.carol.user.publicId }), { status: 'active' }));
  const todo = await createTask(t.bob, t.project, { title: '팀장의 할 일', ownerId: t.bob.user.publicId });
  const held = await toReview(t.carol, await createTask(t.carol, t.project, { title: '보류한 리뷰', ownerId: t.carol.user.publicId }));
  expect((await write(t.bob.context, `/api/v1/tasks/${held.id}/hold`, { reason: '기다림' }, { expectedVersion: held.version })).status()).toBe(200);
  let done = await toReview(t.carol, await createTask(t.carol, t.project, { title: '끝난 업무', ownerId: t.carol.user.publicId }));
  done = await changed(await patch(t.bob, done, { step: 'next' }));
  expect(done.status).toBe('done');
  await askChange(t.dave, working, { priority: 'high' });
  await askChange(t.carol, todo, { priority: 'low' });
  await askChange(t.dave, todo, { title: '팀장의 할 일 고침' });
  // 넘긴 사람과 책임자가 다른 일반 업무. 넘긴 데이브와 책임자 캐럴에게는 나오지 않아야 한다.
  const handed = await toReview(t.dave, await createTask(t.dave, t.project, { title: '남이 넘긴 일반 업무', ownerId: t.carol.user.publicId }));
  const all = [plain, strict, working, todo, held, done, handed];
  // 업무마다 책임자와 지금의 판단 단계로 넘긴 사람. 결정함은 이 둘을 리뷰 묶음에서 뺀다.
  const own = new Map<string, string[]>([
    [plain.id, [t.carol.user.publicId]],
    [strict.id, [t.dave.user.publicId]],
    [working.id, [t.carol.user.publicId]],
    [todo.id, [t.bob.user.publicId]],
    [held.id, [t.carol.user.publicId]],
    [done.id, [t.carol.user.publicId, t.bob.user.publicId]],
    [handed.id, [t.carol.user.publicId, t.dave.user.publicId]],
  ]);

  for (const who of [t.lead, t.bob, t.carol, t.dave]) {
    const details = await Promise.all(all.map((task) => detail(who, task.id)));
    // 업무 상세의 판단: 지금 판단 단계에 있고 내가 넘길 수 있는 업무, 내가 승인할 수 있는 수정 요청, 내가 거둘 수 있는 요청.
    const advanceable = details.filter((task) => task.canAdvance && task.stepPosition !== null && task.steps[task.stepPosition - 1]!.shape === 'gate' && task.status !== 'done');
    // 리뷰 묶음은 그 가운데 내가 책임자도 넘긴 사람도 아닌 것이다.
    const reviewable = advanceable.filter((task) => !own.get(task.id)!.includes(who.user.publicId)).map((task) => task.id);
    // 빠진 것은 넘길 수 없어서가 아니라 내 것이어서 빠진 것이다.
    if (who === t.carol) expect(advanceable.map((task) => task.title).sort()).toEqual(['남이 넘긴 일반 업무', '리뷰 필수 업무의 코드 리뷰', '일반 업무의 리뷰']);
    const decidable = details.flatMap((task) => task.changeRequests.filter((item) => item.canDecide).map((item) => item.id));
    const cancelable = details.flatMap((task) => task.changeRequests.filter((item) => item.canCancel).map((item) => item.id));

    const mine = await decisions(who);
    expect(mine.review.items.map((item) => item.id).sort(), who.user.displayName).toEqual(reviewable.sort());
    expect(mine.request.items.map((item) => item.id).sort(), who.user.displayName).toEqual(decidable.sort());
    expect(mine.sent.items.map((item) => item.id).sort(), who.user.displayName).toEqual(cancelable.sort());
    expect(await count(who)).toBe(reviewable.length + decidable.length);
  }
  // 시험이 빈 것끼리 비교하지 않았는지: 팀장은 리뷰 셋과 수정 요청 셋을 처리할 수 있다.
  const bob = await decisions(t.bob);
  expect([titles(bob.review), bob.request.total]).toEqual([['일반 업무의 리뷰', '리뷰 필수 업무의 코드 리뷰', '남이 넘긴 일반 업무'], 3]);
  // 캐럴은 자기 업무 둘을 넘길 수 있지만 결정함에는 데이브의 리뷰 필수 업무만, 데이브는 캐럴이 넘긴 일반 업무만 나온다.
  expect([titles((await decisions(t.carol)).review), titles((await decisions(t.dave)).review)]).toEqual([['리뷰 필수 업무의 코드 리뷰'], ['일반 업무의 리뷰']]);
  // 보류한 업무는 풀기 전까지 넘길 수 없으므로 나오지 않고, 풀면 리뷰로 넘어온 순서의 자리에 다시 나온다.
  const heldNow = await detail(t.bob, held.id);
  expect((await write(t.bob.context, `/api/v1/tasks/${held.id}/unhold`, {}, { expectedVersion: heldNow.version })).status()).toBe(200);
  expect(titles((await decisions(t.bob)).review)).toEqual(['일반 업무의 리뷰', '리뷰 필수 업무의 코드 리뷰', '보류한 리뷰', '남이 넘긴 일반 업무']);
});

test('구성원이 아닌 프로젝트, 나간 프로젝트와 보관한 프로젝트의 것은 결정함에 나오지 않는다', async () => {
  const mine = await team('내 프로젝트');
  // 같은 상태의 업무가 있는 다른 팀의 프로젝트. 아래의 outsider는 여기에 속하지 않는다.
  const other = await team('남의 프로젝트');
  for (const t of [mine, other]) {
    await toReview(t.carol, await createTask(t.lead, t.project, { title: `${t.project.name}의 리뷰`, ownerId: t.carol.user.publicId, reviewRequired: true }));
    const todo = await createTask(t.carol, t.project, { title: `${t.project.name}의 할 일`, ownerId: t.carol.user.publicId });
    await askChange(t.dave, todo, { priority: 'high' });
  }

  // 내 프로젝트의 팀장에게는 내 프로젝트의 것만 나온다.
  const bob = await decisions(mine.bob);
  expect([titles(bob.review), titles(bob.request), await count(mine.bob)]).toEqual([[`${mine.project.name}의 리뷰`], [`${mine.project.name}의 할 일`], 2]);
  expect(JSON.stringify(bob)).not.toContain(other.project.name);
  expect(JSON.stringify(bob)).not.toContain(other.carol.user.displayName);

  // 어느 프로젝트에도 속하지 않은 사람에게는 아무것도 나오지 않는다.
  const outsider = await person('바깥 사람');
  expect(await decisions(outsider)).toEqual({ now: expect.any(String), deferred: { total: 0, items: [] }, decision: { total: 0, items: [] }, document: { total: 0, items: [] }, review: { total: 0, items: [] }, request: { total: 0, items: [] }, sent: { total: 0, items: [] } });
  expect(await count(outsider)).toBe(0);

  // 프로젝트에서 내보낸 사람에게는 그 프로젝트의 것이 더는 나오지 않는다. 자기가 올린 요청도 마찬가지다.
  expect((await decisions(mine.dave)).sent.total).toBe(1);
  await removeMember(owner, mine.project.id, mine.dave.user.id);
  expect(await decisions(mine.dave)).toMatchObject({ review: { total: 0 }, request: { total: 0 }, sent: { total: 0 } });

  // 보관한 프로젝트에서는 처리할 수 없으므로 결정함에서도 빠진다. 되살리면 다시 나온다.
  const archive = async (state: string) => {
    const { version } = await projectDetail(other.lead.context, other.project.publicId);
    return write(other.lead.context, `/api/v1/projects/${other.project.publicId}/${state}`, {}, { expectedVersion: version });
  };
  expect(await count(other.bob)).toBe(2);
  expect((await archive('archive')).status()).toBe(200);
  expect(await decisions(other.bob)).toMatchObject({ review: { total: 0 }, request: { total: 0 }, sent: { total: 0 } });
  expect([await count(other.bob), (await decisions(other.dave)).sent.total]).toEqual([0, 0]);
  expect((await archive('restore')).status()).toBe(200);
  expect(await count(other.bob)).toBe(2);
});

test('로그인하지 않았거나 정지된 계정은 결정함을 읽을 수 없다', async () => {
  const anonymous = await request.newContext({ baseURL: apiUrl });
  contexts.push(anonymous);
  await expectError(await anonymous.get('/api/v1/decisions'), 401, 'unauthenticated');
  await expectError(await anonymous.get('/api/v1/decisions/count'), 401, 'unauthenticated');

  const t = await team();
  await toReview(t.carol, await createTask(t.lead, t.project, { title: '정지 전의 리뷰', ownerId: t.carol.user.publicId, reviewRequired: true }));
  expect(await count(t.bob)).toBe(1);
  await owner.query('update mandu.users set disabled_at = now() where id = $1', [t.bob.user.id]);
  await expectError(await t.bob.context.get('/api/v1/decisions'), 401, 'unauthenticated');
  await expectError(await t.bob.context.get('/api/v1/decisions/count'), 401, 'unauthenticated');
});

test('묶음마다 오래 기다린 것부터 100건까지만 싣고 전체 건수를 따로 알린다', async () => {
  const t = await team();
  const first = await createTask(t.carol, t.project, { title: '요청이 몰린 업무 1', ownerId: t.carol.user.publicId });
  // 업무 하나에 열어 둘 수 있는 요청은 20건이므로 여섯 업무에 나눠 105건을 넣는다. 시각은 넣은 순서대로 1초씩 늦다.
  const tasks = [first];
  for (let index = 2; index <= 6; index += 1) tasks.push(await createTask(t.carol, t.project, { title: `요청이 몰린 업무 ${index}`, ownerId: t.carol.user.publicId }));
  await owner.query(
    `insert into mandu.task_change_requests (task_id, requested_by, changes, note, created_at)
     select k.id, $2, '{"priority": "high"}'::jsonb, '', now() - interval '1 day' + make_interval(secs => n)
     from generate_series(1, 105) n
     join mandu.tasks k on k.public_id = ($1::uuid[])[1 + (n - 1) / 20]`,
    [tasks.map((task) => task.id), t.dave.user.id],
  );

  const mine = await decisions(t.carol);
  expect([mine.request.total, mine.request.items.length, await count(t.carol)]).toEqual([105, 100, 105]);
  // 가장 오래된 것이 맨 위다.
  const times = mine.request.items.map((item) => Date.parse(item.at));
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(mine.request.items[0]!.task.title).toBe('요청이 몰린 업무 1');
  expect(mine.request.items[99]!.task.title).toBe('요청이 몰린 업무 5');
  const ids = new Set<string>();
  for (const offset of [0, 50, 100]) {
    const page = await (await t.carol.context.get(`/api/v1/notifications?offset=${offset}`)).json();
    expect(page.count).toBe(105);
    expect(page.items).toHaveLength(Math.min(50, 105 - offset));
    for (const item of page.items) ids.add(item.id);
  }
  expect(ids.size).toBe(105);
  const sent = await decisions(t.dave);
  expect([sent.sent.total, sent.sent.items.length, await count(t.dave)]).toEqual([105, 100, 0]);
});

test('리뷰 알림은 수신자별로 한 번만 읽고, 되돌렸다가 다시 넘기면 새 알림이 생긴다', async () => {
  const t = await team();
  let task = await toReview(t.carol, await createTask(t.carol, t.project, { title: '주문 내역', ownerId: t.carol.user.publicId }));
  const mine = await notices(t.bob);
  expect(mine).toMatchObject([{ kind: 'review', taskId: task.id, title: task.title }]);
  expect(await notices(t.carol)).toEqual([]);
  const id = mine[0]!.id;
  const other = (await notices(t.lead))[0]!;
  expect(other.id).not.toBe(id);
  const operationId = randomUUID();
  for (const response of await Promise.all([markRead(t.bob, id, operationId), markRead(t.bob, id, operationId), markRead(t.bob, id)])) {
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ read: true });
  }
  expect(await notices(t.bob)).toEqual([]);
  expect(await notices(t.lead)).toEqual([other]);
  expect(await count(t.bob)).toBe(1);
  expect((await detail(t.bob, task.id)).version).toBe(task.version);

  task = await changed(await patch(t.bob, task, { step: 'back' }));
  expect(await notices(t.lead)).toEqual([]);
  const returned = await notices(t.carol);
  expect(returned).toMatchObject([{ kind: 'returned', taskId: task.id }]);
  task = await changed(await patch(t.carol, task, { step: 'next' }));
  expect(await notices(t.carol)).toEqual([]);
  const again = await notices(t.bob);
  expect(again).toHaveLength(1);
  expect(again[0]!.id).not.toBe(id);
  await expectError(await markRead(t.lead, other.id), 403, 'forbidden');
  await changed(await patch(t.bob, task, { step: 'next' }));
  await expectError(await markRead(t.carol, returned[0]!.id), 403, 'forbidden');
  expect(await notices(t.lead)).toEqual([]);
});

test('로그인, 수신자, 현재 역할과 프로젝트 상태를 확인하고 거절된 알림은 읽지 않는다', async ({ request: anonymous }) => {
  const t = await team();
  const task = await createTask(t.lead, t.project, { title: '승인 전 제목', ownerId: t.carol.user.publicId });
  await askChange(t.dave, task, { priority: 'high' });
  const mine = await notices(t.bob);
  expect(mine).toMatchObject([{ kind: 'request', title: task.title, changeFields: ['priority'] }]);
  const id = mine[0]!.id;
  for (const path of ['/api/v1/notifications', '/api/v1/notifications/count']) {
    await expectError(await anonymous.get(path), 401, 'unauthenticated');
    await expectError(await t.bob.context.get(path + '?recipient=1'), 400, 'invalid_request');
  }
  await expectError(await markRead({ context: anonymous }, id), 401, 'unauthenticated');
  await expectError(await markRead(t.bob, 'invalid'), 400, 'invalid_request');
  await expectError(await write(t.bob.context, `/api/v1/notifications/${id}/read`, { recipient: t.lead.user.publicId }), 400, 'invalid_request');
  const outsider = await person('외부인');
  for (const who of [outsider, t.lead, t.dave]) {
    const hidden = await markRead(who, id);
    await expectError(hidden, 403, 'forbidden');
    expect(await hidden.json()).toEqual(await (await markRead(who, randomUUID())).json());
  }
  expect(await notices(outsider)).toEqual([]);
  expect(await notices(t.dave)).toEqual([]);
  expect(await notices(t.bob)).toEqual(mine);
  const archive = async (action: string) => {
    const { version } = await projectDetail(t.lead.context, t.project.publicId);
    expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/${action}`, {}, { expectedVersion: version })).status()).toBe(200);
  };
  await archive('archive');
  expect(await notices(t.bob)).toEqual([]);
  await expectError(await markRead(t.bob, id), 403, 'forbidden');
  await archive('restore');
  expect(await notices(t.bob)).toEqual(mine);

  const old = (await notices(t.carol))[0]!;
  await changed(await patch(t.lead, task, { title: '현재 제목', ownerId: t.bob.user.publicId }));
  expect(await notices(t.carol)).toEqual([]);
  await expectError(await markRead(t.carol, old.id), 403, 'forbidden');
  expect(await notices(t.bob)).toMatchObject([{ id, title: '현재 제목' }]);
  await removeMember(owner, t.project.id, t.bob.user.id);
  expect(await notices(t.bob)).toEqual([]);
  await expectError(await markRead(t.bob, id), 403, 'forbidden');
  expect((await owner.query('select read_at from mandu.notifications where public_id = $1', [id])).rows).toEqual([{ read_at: null }]);
});

test('최종 승인 알림은 지금 승인할 수 있는 사람만 확인한다', async () => {
  const t = await team();
  let task = await toReview(t.carol, await createTask(t.carol, t.project, { title: '주문 화면', ownerId: t.carol.user.publicId, reviewRequired: true }));
  for (const who of [t.bob, t.carol, t.dave]) task = await changed(await patch(who, task, { step: 'next' }));
  expect(await notices(t.dave)).toEqual([]);
  const mine = await notices(t.bob);
  expect(mine).toMatchObject([{ kind: 'approval', taskId: task.id }]);
  await owner.query("update mandu.memberships set role = 'member' where project_id = $1 and user_id = $2", [t.project.id, t.bob.user.id]);
  expect(await notices(t.bob)).toEqual([]);
  await expectError(await markRead(t.bob, mine[0]!.id), 403, 'forbidden');
  await changed(await patch(t.lead, task, { step: 'next' }));
  expect(await notices(t.lead)).toEqual([]);
});

test('단계와 책임자를 함께 바꾸면 열린 수정 요청은 새 책임자에게만 이어지고 완료한 뒤에는 읽을 수 없다', async () => {
  const t = await team();
  const next = await person('새 책임자');
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, next.user.id]);
  let task = await createTask(t.lead, t.project, { title: '일정 바꾸기', ownerId: t.carol.user.publicId });
  await askChange(t.dave, task, { priority: 'high' });
  const old = (await notices(t.carol))[0]!;
  task = await changed(await patch(t.lead, task, { status: 'active', ownerId: next.user.publicId }));
  await expectError(await markRead(t.carol, old.id), 403, 'forbidden');
  const incoming = await notices(next);
  expect(incoming).toMatchObject([{ kind: 'request', taskId: task.id }]);
  for (const who of [next, next, t.bob]) task = await changed(await patch(who, task, { step: 'next' }));
  expect(task.status).toBe('done');
  expect(await notices(next)).toEqual([]);
  await expectError(await markRead(next, incoming[0]!.id), 403, 'forbidden');
  expect((await owner.query('select read_at from mandu.notifications where public_id = $1', [incoming[0]!.id])).rows).toEqual([{ read_at: null }]);
});

async function readyForReview(t: Team) {
  const task = await createTask(t.carol, t.project, {
    title: '주문 내역의 날짜 표시', result: '주문 목록과 상세에서 같은 주문의 날짜가 일치하는 것을 확인했습니다.', ownerId: t.carol.user.publicId,
    goal: '주문한 날짜를 휴대전화에서도 한눈에 확인할 수 있게 합니다.',
    criteria: '주문 목록과 상세 화면에 같은 날짜가 표시됩니다.',
  });
  const started = await changed(await patch(t.carol, task, { status: 'active' }));
  return changed(await patch(t.carol, started, { step: 'next' }));
}

test('지정한 구성원만 리뷰를 처리하고, 떠나면 책임자에게 알리고 다른 구성원에게 다시 요청한다', async () => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  expect(review).toMatchObject({ reviewer: { id: t.dave.user.publicId }, canAdvance: false });
  expect(await notices(t.dave)).toMatchObject([{ kind: 'review', taskId: work.id }]);
  expect(await notices(t.bob)).toEqual([]);
  expect([await count(t.dave), await count(t.lead), await count(t.bob)]).toEqual([1, 0, 0]);
  for (const step of ['next', 'back']) {
    await expectError(await patch(t.lead, review, { step }), 400, 'invalid_request');
  }
  expect((await detail(t.lead, review.id)).version).toBe(review.version);
  await removeMember(owner, t.project.id, t.dave.user.id);
  const released = await detail(t.carol, work.id);
  expect(released).toMatchObject({ version: review.version + 1, reviewer: null });
  expect(await notices(t.carol)).toMatchObject([{ kind: 'reviewerLeft', taskId: work.id }]);
  expect(await notices(t.bob)).toMatchObject([{ kind: 'review', taskId: work.id }]);
  expect([await count(t.dave), await count(t.lead), await count(t.bob)]).toEqual([0, 1, 1]);
  await expectError(await patch(t.bob, review, { step: 'next' }), 409, 'version_conflict');
  await changed(await patch(t.bob, released, { step: 'next' }));
  expect(await notices(t.carol)).toEqual([]);
});

test('권한이 없거나 업무가 끝나면 리뷰 지정도 단계 이동도 저장하지 않는다', async ({ request: anonymous }) => {
  const t = await team();
  const work = await readyForReview(t);
  const outsider = await person('다른 프로젝트 팀원');
  const send = { step: 'next', reviewerId: t.bob.user.publicId };
  await expectError(await patch({ ...t.carol, context: anonymous }, work, send), 401, 'unauthenticated');
  for (const who of [outsider, t.dave]) await expectError(await patch(who, work, send), 403, 'forbidden');
  for (const reviewerId of [t.carol.user.publicId, outsider.user.publicId, randomUUID()]) {
    await expectError(await patch(t.carol, work, { ...send, reviewerId }), 400, 'invalid_request');
  }
  const state = async (action: string) => {
    const { version } = await projectDetail(t.lead.context, t.project.publicId);
    expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/${action}`, {}, { expectedVersion: version })).status()).toBe(200);
  };
  await state('archive');
  await expectError(await patch(t.carol, work, send), 403, 'forbidden');
  await state('restore');
  expect(await detail(t.carol, work.id)).toMatchObject({ version: work.version, reviewer: null, stepPosition: 2 });
  expect(await notices(t.bob)).toEqual([]);
  const review = await changed(await patch(t.carol, work, send));
  const done = await changed(await patch(t.bob, review, { step: 'next' }));
  await expectError(await patch(t.carol, done, send), 403, 'forbidden');
  expect(await detail(t.carol, work.id)).toMatchObject({ version: done.version, reviewer: null, status: 'done' });
});

test('업무 상세에서 리뷰할 사람을 고르고 휴대전화에서도 이번 차례를 확인한다', async ({ page }) => {
  const t = await team();
  const task = await readyForReview(t);
  await page.context().addCookies([{ name: SESSION_COOKIE, value: t.carol.user.sessionToken, url: apiUrl }]);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(`/projects/${t.project.publicId}/tasks/${task.id}`);
  const field = page.getByRole('combobox', { name: '리뷰할 사람' });
  await expect(field).toHaveValue('');
  await expect(field.locator('option')).toHaveCount(4);
  await field.selectOption(t.dave.user.publicId);
  await page.screenshot({ path: test.info().outputPath('desktop.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '다음 단계: 리뷰', exact: true }).click();
  await expect(page.getByText('리뷰할 사람', { exact: true }).first()).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect(page.getByText(t.dave.user.displayName, { exact: true }).first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('리뷰할 사람', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
  await page.context().addCookies([{ name: SESSION_COOKIE, value: t.dave.user.sessionToken, url: apiUrl }]);
  await page.reload();
  await expect(page.getByRole('button', { name: /수정 요청.*되돌리기/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('mobile.png'), animations: 'disabled' });
  expect((await decisions(t.dave)).review.items[0]?.task.id).toBe(task.id);
});

test('보류 중 리뷰할 사람이 나가면 보류를 풀 때 다른 구성원에게 한 번만 알린다', async () => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  const path = `/api/v1/tasks/${work.id}/`;
  await changed(await write(t.lead.context, path + 'hold', { reason: '일정 조정' }, { expectedVersion: review.version }));
  const project = await projectDetail(t.dave.context, t.project.publicId);
  expect((await write(t.dave.context, `/api/v1/projects/${project.id}/leave`, {}, { expectedVersion: project.version })).status()).toBe(200);
  expect(await notices(t.bob)).toEqual([]);
  const released = await detail(t.carol, work.id);
  await changed(await write(t.lead.context, path + 'unhold', {}, { expectedVersion: released.version }));
  expect(await notices(t.bob)).toMatchObject([{ kind: 'review', taskId: work.id }]);
});

test('검수 중인 업무의 리뷰어를 제외할 때는 잠금을 기다리지 않고 충돌을 알린다', async () => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  const client = await owner.connect();
  try {
    await client.query('begin');
    await client.query('select id from mandu.tasks where public_id=$1 for update', [work.id]);
    const project = await projectDetail(t.lead.context, t.project.publicId);
    await expectError(await write(t.lead.context, `/api/v1/projects/${project.id}/members/${t.dave.user.publicId}/remove`,
      {}, { expectedVersion: project.version }), 409, 'version_conflict');
  } finally {
    await client.query('rollback');
    client.release();
  }
  expect(await detail(t.dave, work.id)).toMatchObject({ version: review.version, reviewer: { id: t.dave.user.publicId } });
});

test('업무 책임자, 소유자와 팀장은 단계 이동 없이 리뷰 지정을 바꾸거나 푼다', async ({ request: anonymous }) => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  const change = { reviewerId: t.bob.user.publicId };
  await expectError(await patch({ ...t.carol, context: anonymous }, review, change), 401, 'unauthenticated');
  for (const who of [t.dave, await person('비구성원')]) {
    await expectError(await patch(who, review, change), 403, 'forbidden');
    await expectError(await patch(who, review, { reviewerId: null }), 403, 'forbidden');
  }
  for (const reviewerId of [t.carol.user.publicId, t.lead.user.publicId, randomUUID()]) {
    await expectError(await patch(t.lead, review, { reviewerId }), 400, 'invalid_request');
  }
  await expectError(await patch(t.carol, review, { ...change, title: '다른 변경' }), 400, 'invalid_request');
  expect(await detail(t.carol, work.id)).toMatchObject({ version: review.version, reviewer: { id: t.dave.user.publicId } });
  const state = async (action: string) => {
    const { version } = await projectDetail(t.lead.context, t.project.publicId);
    expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/${action}`, {}, { expectedVersion: version })).status()).toBe(200);
  };
  await state('archive');
  await expectError(await patch(t.carol, review, change), 403, 'forbidden');
  await state('restore');
  const replaced = await changed(await patch(t.carol, review, change));
  expect(replaced).toMatchObject({ stepPosition: review.stepPosition, version: review.version + 1, reviewer: { id: change.reviewerId } });
  expect(await notices(t.dave)).toEqual([]);
  expect(await notices(t.bob)).toMatchObject([{ kind: 'review', taskId: work.id }]);
  await expectError(await patch(t.dave, review, { step: 'next' }), 409, 'version_conflict');
  const cleared = await changed(await patch(t.lead, replaced, { reviewerId: null }));
  expect(cleared).toMatchObject({ reviewer: null, stepPosition: review.stepPosition });
  expect([await count(t.lead), await count(t.dave), await count(t.bob)]).toEqual([1, 1, 1]);
  const assigned = await changed(await patch(t.bob, cleared, { reviewerId: t.dave.user.publicId }));
  expect(await notices(t.bob)).toEqual([]);
  expect(await notices(t.dave)).toHaveLength(1);
  const done = await changed(await patch(t.dave, assigned, { step: 'next' }));
  await expectError(await patch(t.carol, done, change), 403, 'forbidden');
  expect(await detail(t.carol, work.id)).toMatchObject({ reviewer: null, version: done.version });
});

test('리뷰어의 계정 정지 시 지정을 풀고 책임자에게 알린다', async () => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  await owner.query('update mandu.users set disabled_at = now() where id = $1', [t.dave.user.id]);
  const released = await detail(t.bob, work.id);
  expect(released).toMatchObject({ reviewer: null, version: review.version + 1, canAdvance: true });
  expect(await notices(t.carol)).toMatchObject([{ kind: 'reviewerLeft', taskId: work.id }]);
  expect(await notices(t.bob)).toMatchObject([{ kind: 'review', taskId: work.id }]);
  await expectError(await patch(t.carol, released, { reviewerId: t.dave.user.publicId }), 400, 'invalid_request');
  await changed(await patch(t.bob, released, { step: 'next' }));
});

test('미지정 리뷰는 기존 판단자 모두에게 알리고 한 사람이 처리하면 모두의 차례가 끝난다', async () => {
  const t = await team();
  const work = await readyForReview(t);
  const review = await changed(await patch(t.carol, work, { step: 'next' }));
  expect(review).toMatchObject({ reviewer: null });
  for (const who of [t.lead, t.bob, t.dave]) {
    expect(await count(who)).toBe(1);
    expect(await notices(who)).toMatchObject([{ kind: 'review', taskId: work.id }]);
  }
  expect(await notices(t.carol)).toEqual([]);
  await changed(await patch(t.dave, review, { step: 'next' }));
  for (const who of [t.lead, t.bob, t.dave]) expect(await notices(who)).toEqual([]);
});

test('컴퓨터에서 리뷰할 사람을 바꾸고 휴대전화에서 지정을 해제한다', async ({ page }) => {
  const t = await team();
  const work = await readyForReview(t);
  await changed(await patch(t.carol, work, { step: 'next', reviewerId: t.dave.user.publicId }));
  await page.context().addCookies([{ name: SESSION_COOKIE, value: t.carol.user.sessionToken, url: apiUrl }]);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(`/projects/${t.project.publicId}/tasks/${work.id}`);
  const change = page.getByRole('button', { name: '리뷰할 사람 변경' });
  const dialog = page.getByRole('dialog', { name: '리뷰할 사람 변경' });
  const field = dialog.getByRole('combobox', { name: '리뷰할 사람' });
  await page.getByRole('region', { name: '작업 결과' }).getByRole('button', { name: '고치기' }).click();
  await page.getByRole('textbox', { name: '작업 결과' }).fill('저장하지 않은 결과');
  await expect(change).toBeDisabled();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await change.click();
  await expect(field).toHaveValue(t.dave.user.publicId);
  await field.selectOption(t.bob.user.publicId);
  await page.screenshot({ path: test.info().outputPath('replace.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText(t.bob.user.displayName, { exact: true }).first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  // 휴대전화에서 다시 열어 서버에 저장된 지정을 확인한다.
  await page.reload();
  await change.click();
  await expect(field).toHaveValue(t.bob.user.publicId);
  await field.selectOption('');
  await page.screenshot({ path: test.info().outputPath('clear.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '지정 해제' }).click();
  await expect(page.getByRole('button', { name: '리뷰할 사람 지정' })).toBeVisible();
  expect(await detail(t.carol, work.id)).toMatchObject({ reviewer: null, stepPosition: 3 });
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(390);
});

test('리뷰를 맡은 AI의 책임자가 바뀌면 새 책임자에게 알리고 정지되면 지정을 푼다', async () => {
  const t = await team();
  const agent = await addSignedInAgent(owner, '검토', apiServerEnv.MANDU_SESSION_SECRET!, t.lead.user.id);
  await owner.query("insert into mandu.memberships(project_id,user_id,role) values($1,$2,'member')", [t.project.id, agent.id]);
  const work = await readyForReview(t);
  await changed(await patch(t.carol, work, { step: 'next', reviewerId: agent.publicId }));
  const first = (await notices(t.lead))[0]!;
  expect(first.kind).toBe('agentReview');
  await owner.query('update mandu.users set managed_by=$1 where id=$2', [t.bob.user.id, agent.id]);
  expect(await notices(t.lead)).toEqual([]);
  const next = await notices(t.bob);
  expect(next).toMatchObject([{ kind: 'agentReview', taskId: work.id }]);
  expect(next[0]!.id).not.toBe(first.id);
  await owner.query('update mandu.users set disabled_at=now() where id=$1', [t.bob.user.id]);
  expect(await detail(t.lead, work.id)).toMatchObject({ reviewer: null, canAdvance: true });
  expect(await notices(t.carol)).toMatchObject([{ kind: 'reviewerLeft', taskId: work.id }]);
});
