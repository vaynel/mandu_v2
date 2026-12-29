import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { agentTokenHash, createAgentAccount, createPool, findAgentToken, listAccounts, type Pool, setAccountRights, setAgentManager, signIn, withScope } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb } from './env.js';
import { addAgentToken, addProject, addSignedInAgent, addSignedInUser, AGENT_ISSUER, bearer, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, projectDetail, write } from './http.js';

/* AI 팀원 계정. 사람과 구분되고, 권한 표에서 "불가"인 동작은 DB 함수가 거절하며 저장된 값이 바뀌지 않는지 확인한다.
   AI 팀원의 쓰기는 토큰과 워커 주소(/worker/v1)로 한다. 브라우저 세션은 읽기만 되므로 읽는 확인에만 쓴다.
   워커 주소에 경로가 없는 동작(초대, 나가기, 삭제, 반려 등)의 규칙은 DB 함수를 AI 계정의 범위로 직접 불러 확인한다.
   허용한 것(남의 일반 업무의 리뷰, 자기 업무에 온 수정 요청의 승인)은 되고 AI가 한 것으로 남는지,
   업무 상세가 알려 주는 것(canAdvance, canDecide, canReject)과 실제 결과가 같은지도 확인한다.
   다른 시험과 계정을 함께 쓰지 않는다. */

let owner: Pool;
/** API가 쓰는 앱 계정의 연결. */
let app: Pool;
const contexts: APIRequestContext[] = [];

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
  app = createPool({ ...appDb, max: 2 });
});

test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await owner.end();
  await app.end();
});

interface Who {
  user: SeededUser;
  /** 쓰기와 읽기에 쓰는 연결. 사람은 세션 쿠키, AI 팀원은 토큰이다. */
  context: APIRequestContext;
  /** 브라우저 세션의 연결. 사람은 context와 같고, AI 팀원은 읽기만 되는 세션이다. */
  browser: APIRequestContext;
  /** context가 부르는 주소의 앞부분. 사람은 /api/v1, AI 팀원은 /worker/v1. */
  base: string;
}

interface Named {
  id: string;
  displayName: string;
  kind: 'human' | 'agent';
}

interface Request {
  id: string;
  state: string;
  requestedBy: Named;
  decidedBy: string | null;
  decidedByKind: string | null;
  canDecide: boolean;
  canReject: boolean;
  canCancel: boolean;
}

interface Task {
  id: string;
  title: string;
  version: number;
  status: string;
  stepPosition: number | null;
  steps: Array<{ key: string; shape: 'step' | 'gate' }>;
  owner: Named | null;
  createdBy: Named | null;
  canEdit: boolean;
  canAddSubtask?: boolean;
  children: Array<{ id: string }>;
  canAdvance: boolean;
  history: Array<{ version: number; by: string | null; byKind: string | null; requestedBy: string | null; requestedByKind: string | null; changes: Record<string, unknown> }>;
  changeRequests: Request[];
}

interface DecisionItem {
  id: string;
  owner: Named | null;
  by: Named | null;
}

interface Decisions {
  review: { total: number; items: DecisionItem[] };
  request: { total: number; items: DecisionItem[] };
  sent: { total: number; items: DecisionItem[] };
}

const secret = apiServerEnv.MANDU_SESSION_SECRET!;

async function contextOf(user: SeededUser): Promise<Who> {
  const browser = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${user.sessionToken}` } });
  contexts.push(browser);
  if (user.agentToken === undefined) return { user, context: browser, browser, base: '/api/v1' };
  const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: bearer(user.agentToken) });
  contexts.push(context);
  return { user, context, browser, base: '/worker/v1' };
}

/** AI 계정의 범위로(워커 주소로 온 요청처럼) DB 함수를 직접 부른다. 워커 주소에 경로가 없는 동작의 규칙을 확인할 때 쓴다. 끝나면 되돌린다. */
async function inDb(who: Who, sql: string, params: unknown[] = []): Promise<unknown> {
  const client = await app.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('mandu.user_id', $1, true), set_config('mandu.channel', 'worker', true)", [who.user.id]);
    return (await client.query(sql, params)).rows[0];
  } finally {
    await client.query('rollback');
    client.release();
  }
}

const DENIED = { code: 'MD403' };
const refusedWith = (message: string) => ({ code: 'MD400', message });

const person = async (label: string): Promise<Who> => contextOf(await addSignedInUser(owner, label, secret));
const agentOf = async (label: string, manager: Who | null): Promise<Who> => contextOf(await addSignedInAgent(owner, label, secret, manager?.user.id ?? null));

interface Team {
  project: SeededProject;
  /** 소유자. AI 팀원을 책임지는 사람이기도 하다. */
  lead: Who;
  /** 팀장. */
  bob: Who;
  /** 팀원. */
  carol: Who;
  dave: Who;
  /** AI 팀원. 저장된 역할은 팀원이다. */
  ai: Who;
}

async function team(name = 'AI 팀원 시험'): Promise<Team> {
  const [lead, bob, carol, dave] = await Promise.all([person('소유자'), person('팀장'), person('팀원 캐럴'), person('팀원 데이브')]);
  const ai = await agentOf('Claude', lead);
  const project = await addProject(owner, `${name} ${randomUUID().slice(0, 8)}`, lead.user.id, { [bob.user.id]: 'admin', [carol.user.id]: 'member', [dave.user.id]: 'member', [ai.user.id]: 'member' });
  return { project, lead, bob, carol, dave, ai };
}

async function createTask(who: Who, project: SeededProject, params: Record<string, unknown>): Promise<Task> {
  const response = await write(who.context, `${who.base}/projects/${project.publicId}/tasks`, { result: '시험용 작업 결과', ...params });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as Task;
}

async function changed(response: APIResponse): Promise<Task> {
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).task as Task;
}

function patch(who: Who, task: { id: string; version: number }, params: Record<string, unknown>): Promise<APIResponse> {
  return who.context.patch(`${who.base}/tasks/${task.id}`, {
    headers: { origin: apiUrl },
    data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params },
  });
}

async function detail(who: Who, taskId: string): Promise<Task> {
  const response = await who.context.get(`${who.base}/tasks/${taskId}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).task as Task;
}

const atGate = (task: Task) => task.stepPosition !== null && task.steps[task.stepPosition - 1]!.shape === 'gate';
const stepKey = (task: Task) => (task.stepPosition === null ? null : task.steps[task.stepPosition - 1]!.key);

/** 업무를 시작해 다음 판단 단계까지 넘긴다. */
async function toGate(who: Who, task: Task): Promise<Task> {
  let current = task.status === 'todo' ? await changed(await patch(who, task, { status: 'active' })) : await changed(await patch(who, task, { step: 'next' }));
  while (!atGate(current)) current = await changed(await patch(who, current, { step: 'next' }));
  return current;
}

async function askChange(who: Who, task: Task, changes: Record<string, unknown>): Promise<string> {
  const response = await write(who.context, `${who.base}/tasks/${task.id}/change-requests`, { changes, note: '시험 요청' });
  expect(response.status(), await response.text()).toBe(201);
  const open = ((await response.json()).task as Task).changeRequests.filter((item) => item.state === 'open' && item.requestedBy.id === who.user.publicId);
  return open[0]!.id;
}

/** 요청을 하나 더 올리고 그 업무를 돌려준다. 같은 사람이 한 업무에 요청을 둘 올렸을 때 쓴다. */
async function taskWithRequest(who: Who, task: Task, changes: Record<string, unknown>): Promise<Task> {
  const response = await write(who.context, `${who.base}/tasks/${task.id}/change-requests`, { changes, note: '시험 요청' });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as Task;
}

const decide = (who: Who, requestId: string, verb: 'approve' | 'reject' | 'cancel') => write(who.context, `${who.base}/change-requests/${requestId}/${verb}`);
/** AI 팀원의 반려. 워커 주소에는 반려하는 경로가 없으므로 DB 함수를 직접 부른다. */
const rejectInDb = (who: Who, requestId: string) => inDb(who, 'select mandu.decide_task_change($1, false, $2)', [requestId, '']);

async function decisions(who: Who): Promise<Decisions> {
  // AI 팀원은 워커 주소의 "내가 기다리는 것"에서 같은 세 묶음을 받는다.
  const response = await who.context.get(who.base === '/api/v1' ? '/api/v1/decisions' : '/worker/v1/waiting?limit=50');
  expect(response.status(), await response.text()).toBe(200);
  const body = await response.json();
  return (who.base === '/api/v1' ? body.decisions : body.waiting) as Decisions;
}

/** 거절된 뒤 업무의 버전, 상태와 단계가 그대로인지. */
async function expectUntouched(who: Who, before: Task): Promise<void> {
  const after = await detail(who, before.id);
  expect([after.version, after.status, after.stepPosition, after.title, after.owner?.id]).toEqual([before.version, before.status, before.stepPosition, before.title, before.owner?.id]);
}

async function invitationsOf(who: Who): Promise<Array<{ id: string; projectName: string; role: string; invitedByKind: string; for: Named | null }>> {
  const response = await who.browser.get('/api/v1/invitations');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).invitations;
}

async function invite(who: Who, project: SeededProject, account: SeededUser, role: string): Promise<APIResponse> {
  return write(who.context, `/api/v1/projects/${project.publicId}/invitations`, { accountId: account.publicId, role });
}

const storedRole = async (project: SeededProject, user: SeededUser) =>
  (await owner.query<{ role: string; state: string }>('select role, state from mandu.memberships where project_id = $1 and user_id = $2', [project.id, user.id])).rows[0] ?? null;

test('AI 팀원 계정은 내 계정과 구성원 목록에서 사람과 구분되고, 책임지는 사람의 이름이 함께 나온다', async () => {
  const t = await team();
  const me = await t.ai.browser.get('/api/v1/me');
  expect((await me.json()).user).toEqual({ id: t.ai.user.publicId, displayName: t.ai.user.displayName, kind: 'agent', isInstallAdmin: false, canCreateProjects: false });
  expect((await (await t.carol.context.get('/api/v1/me')).json()).user.kind).toBe('human');

  const members = (await projectDetail(t.carol.context, t.project.publicId)).members as unknown as Array<Record<string, unknown>>;
  expect(members.find((member) => member.id === t.ai.user.publicId)).toEqual({
    id: t.ai.user.publicId,
    displayName: t.ai.user.displayName,
    role: 'member',
    kind: 'agent',
    managedBy: { displayName: t.lead.user.displayName },
  });
  expect(members.find((member) => member.id === t.carol.user.publicId)).toEqual({ id: t.carol.user.publicId, displayName: t.carol.user.displayName, role: 'member', kind: 'human', managedBy: null });
  // 책임지는 사람의 계정 코드와 내부 번호는 싣지 않는다.
  expect(JSON.stringify(members)).not.toContain('managed_by');
  // 구성원이 아닌 사람에게는 구성원 목록을 주지 않는다.
  const outsider = await person('밖의 사람');
  await expectError(await outsider.context.get(`/api/v1/projects/${t.project.publicId}`), 403, 'forbidden');
});

test('AI 팀원은 자기가 맡은 업무의 리뷰를 통과시키거나 되돌릴 수 없고, 책임자를 바꿔도 마찬가지다', async () => {
  const t = await team();
  // AI가 업무를 등록하고 시작해 리뷰로 넘기는 것까지는 된다.
  let task = await toGate(t.ai, await createTask(t.ai, t.project, { title: 'AI가 맡은 업무', ownerId: t.ai.user.publicId }));
  expect([task.status, stepKey(task), task.owner?.kind, task.createdBy?.kind]).toEqual(['review', 'check', 'agent', 'agent']);

  expect((await detail(t.ai, task.id)).canAdvance).toBe(false);
  for (const step of ['next', 'back']) {
    const refused = await patch(t.ai, task, { step });
    await expectError(refused, 400, 'invalid_request');
    expect((await refused.json()).message).toBe('task.gate_by_other');
  }
  await expectUntouched(t.ai, task);
  expect((await decisions(t.ai)).review.items).toEqual([]);

  // 시작한 업무의 책임자는 AI 팀원이 바꿀 수 없다. 책임자에서 빠져 통과시키는 길이 없다.
  const swapped = await patch(t.ai, task, { ownerId: t.carol.user.publicId });
  await expectError(swapped, 400, 'invalid_request');
  expect((await swapped.json()).message).toBe('task.owner_by_person');
  await expectUntouched(t.ai, task);
  // 할 일 상태에서는 사람 팀원처럼 자기 업무의 책임자를 바꿀 수 있다.
  const fresh = await createTask(t.ai, t.project, { title: '시작 전의 AI 업무', ownerId: t.ai.user.publicId });
  expect((await changed(await patch(t.ai, fresh, { ownerId: t.carol.user.publicId }))).owner?.id).toBe(t.carol.user.publicId);

  // 사람이 통과시키면 끝난다.
  task = await changed(await patch(t.bob, task, { step: 'next' }));
  expect([task.status, task.history[0]!.by, task.history[0]!.byKind]).toEqual(['done', t.bob.user.displayName, 'human']);
});

/** AI 팀원의 통과와 되돌리기가 사유와 함께 거절되고 업무가 그대로인지. */
async function expectGateRefused(who: Who, task: Task, reason = 'task.gate_by_other'): Promise<void> {
  expect((await detail(who, task.id)).canAdvance, task.title).toBe(false);
  for (const step of ['next', 'back']) {
    const refused = await patch(who, task, { step });
    await expectError(refused, 400, 'invalid_request');
    expect((await refused.json()).message, `${task.title} ${step}`).toBe(reason);
  }
  await expectUntouched(who, task);
  expect((await decisions(who)).review.items.map((item) => item.id)).not.toContain(task.id);
}

// 상위 업무의 버전은 하위 업무를 붙여도 오르지 않는다. 거절 뒤에는 새 업무 자체가 없는지 확인한다.
async function refuseChild(t: Team, parentId: string, context = t.ai.context, status = 400): Promise<void> {
  const title = randomUUID();
  const response = await write(context, `/worker/v1/projects/${t.project.publicId}/tasks`, { title, parentId });
  await expectError(response, status, status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'invalid_request');
  if (status === 400) expect((await response.json()).message).toBe('task.parent_not_allowed');
  expect((await owner.query('select 1 from mandu.tasks where project_id = $1 and title = $2', [t.project.id, title])).rows).toEqual([]);
}

test('AI가 책임지는 사람의 업무에 하위 업무를 추가해도 상위 업무를 고치거나 두 AI가 자기 작업을 통과시킬 수 없다', async () => {
  const t = await team();
  const other = await agentOf('다른 AI', t.carol);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, other.user.id]);
  const parent = await createTask(t.lead, t.project, { title: '사람이 등록하고 다른 사람이 맡은 업무', ownerId: t.carol.user.publicId });
  expect(await detail(t.ai, parent.id)).toMatchObject({ canAddSubtask: true, canEdit: false, canAdvance: false, canAttach: false });
  const child = await createTask(t.ai, t.project, { title: '다른 AI에게 맡긴 하위 업무', parentId: parent.id, ownerId: other.user.publicId });
  expect(child).toMatchObject({ parentId: parent.id, createdBy: { id: t.ai.user.publicId } });
  for (const changes of [{ title: '변경' }, { goal: '변경' }, { ownerId: t.ai.user.publicId }, { status: 'active' }]) {
    await expectError(await patch(t.ai, parent, changes), 403, 'forbidden');
  }
  await expectUntouched(t.lead, parent);
  expect(await detail(t.lead, parent.id)).toMatchObject({ goal: '', children: [{ id: child.id }] });
  const gate = await toGate(other, child);
  await expectGateRefused(t.ai, gate);
  await expectGateRefused(other, gate);
  expect((await changed(await patch(t.lead, gate, { step: 'next' }))).status).toBe('done');
  // 상위 업무를 맡은 사람이 이 AI를 책임져도 만든 사람이 다르면 거절한다.
  await refuseChild(t, parent.id, other.context);
  await refuseChild(t, (await createTask(other, t.project, { title: '다른 사람의 AI가 만든 업무' })).id);
});

test('책임지는 사람이 바뀌거나 프로젝트를 떠나거나 정지되면 이전에 보이던 하위 업무 추가가 거절된다', async () => {
  const t = await team();
  const old = await createTask(t.lead, t.project, { title: '이전 책임자가 만든 업무' });
  const current = await createTask(t.carol, t.project, { title: '새 책임자가 만든 업무' });
  expect((await detail(t.ai, old.id)).canAddSubtask).toBe(true);
  await refuseChild(t, current.id);
  await setAgentManager(migratorDb, t.ai.user.publicId, t.carol.user.publicId);
  await refuseChild(t, old.id, t.ai.context, 401);
  const ai = await contextOf({ ...t.ai.user, agentToken: await addAgentToken(owner, t.ai.user.id) });
  await refuseChild(t, old.id, ai.context);
  expect((await detail(ai, old.id)).canAddSubtask).toBe(false);
  await createTask(ai, t.project, { title: '바뀐 뒤 추가', parentId: current.id });
  await removeMember(owner, t.project.id, t.carol.user.id);
  await refuseChild(t, current.id, ai.context);
  expect((await detail(ai, current.id)).canAddSubtask).toBe(false);
  await setAgentManager(migratorDb, ai.user.publicId, t.bob.user.publicId);
  const again = await contextOf({ ...ai.user, agentToken: await addAgentToken(owner, ai.user.id) });
  const last = await createTask(t.bob, t.project, { title: '정지 전 업무' });
  expect((await detail(again, last.id)).canAddSubtask).toBe(true);
  await setAccountRights(migratorDb, t.bob.user.publicId, { disabled: true });
  await refuseChild(t, last.id, again.context, 401);
});

test('인증 뒤 책임지는 사람이 바뀌면 이전 서버에서 보낸 요청으로 새 책임자의 업무에 하위 업무를 붙일 수 없다', async () => {
  const t = await team();
  const parent = await createTask(t.carol, t.project, { title: '새 책임자가 만든 업무' });
  // 인증과 쓰기 사이에 책임자가 바뀌는 순서를 재현한다. 이전 서버에서 인증을 마쳤을 때의 범위를 그대로 쓴다.
  const authenticated = await findAgentToken(app, agentTokenHash(t.ai.user.agentToken!)!);
  expect(authenticated).not.toBeNull();
  await setAgentManager(migratorDb, t.ai.user.publicId, t.carol.user.publicId);
  const scope = { userId: authenticated!.id, deviceId: authenticated!.deviceId, channel: 'worker', access: 'write' } as const;
  await expect(withScope(app, scope, (tx) =>
    tx.query('select mandu.create_task($1, $2)', [t.project.publicId, JSON.stringify({ title: '교체 전에 보낸 요청', parentId: parent.id })]),
  )).rejects.toMatchObject(DENIED);
  expect((await detail(t.carol, parent.id)).children).toEqual([]);
});

test('인증하지 않았거나 구성원이 아니거나 프로젝트가 보관됐으면 하위 업무가 생기지 않는다', async () => {
  const t = await team();
  const parent = await createTask(t.lead, t.project, { title: '상위 업무' });
  const anonymous = await request.newContext({ baseURL: apiUrl });
  contexts.push(anonymous);
  await refuseChild(t, parent.id, anonymous, 401);
  const outsider = await agentOf('참여하지 않은 AI', t.lead);
  await refuseChild(t, parent.id, outsider.context, 403);
  const elsewhere = await addProject(owner, '다른 프로젝트', t.lead.user.id);
  await refuseChild(t, (await createTask(t.lead, elsewhere, { title: '다른 프로젝트의 업무' })).id);
  const { version } = await projectDetail(t.lead.context, t.project.publicId);
  expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/archive`, {}, { expectedVersion: version })).status()).toBe(200);
  await refuseChild(t, parent.id, t.ai.context, 403);
  expect((await detail(t.ai, parent.id)).canAddSubtask).toBe(false);
});

test('리뷰와 보류 중인 남의 업무, 끝난 내 업무와 하위 업무에는 새 권한으로 하위 업무를 붙이지 못한다', async () => {
  const t = await team();
  const make = (title: string, who = t.lead) => createTask(t.lead, t.project, { title, ownerId: who.user.publicId });
  const held = await make('보류');
  expect((await write(t.bob.context, `/api/v1/tasks/${held.id}/hold`, { reason: '중단' }, { expectedVersion: held.version })).status()).toBe(200);
  const review = await toGate(t.lead, await make('리뷰'));
  const done = await changed(await patch(t.bob, await toGate(t.ai, await make('완료', t.ai)), { step: 'next' }));
  const todo = await make('취소', t.ai);
  const canceled = await changed(await write(t.lead.context, `/api/v1/tasks/${todo.id}/cancel`, { reason: '중단' }, { expectedVersion: todo.version }));
  const child = await createTask(t.lead, t.project, { title: '사람이 붙인 하위 업무', parentId: review.id, ownerId: t.ai.user.publicId });
  for (const parent of [held, review, done, canceled, child]) {
    await refuseChild(t, parent.id);
    expect((await detail(t.ai, parent.id)).canAddSubtask).toBe(false);
  }
});

test('AI가 진행 중에 붙인 필수 하위 업무는 상위 업무 완료를 막고 소유자와 팀장이 취소하거나 삭제하면 풀린다', async () => {
  const t = await team();
  const parent = await createTask(t.lead, t.project, { title: '진행 중 업무', ownerId: t.lead.user.publicId });
  const active = await changed(await patch(t.lead, parent, { status: 'active' }));
  const first = await createTask(t.ai, t.project, { title: '취소할 업무', parentId: active.id });
  const second = await createTask(t.ai, t.project, { title: '지울 업무', parentId: active.id });
  const gate = await toGate(t.lead, active);
  const blocked = async () => {
    const response = await patch(t.bob, gate, { step: 'next' });
    await expectError(response, 400, 'invalid_request');
    expect((await response.json()).message).toBe('task.subtasks_open');
    await expectUntouched(t.lead, gate);
  };
  await blocked();
  const cancel = await write(t.lead.context, `/api/v1/tasks/${first.id}/cancel`, { reason: '범위 조정' }, { expectedVersion: first.version });
  expect((await changed(cancel)).status).toBe('canceled');
  await blocked();
  expect((await write(t.bob.context, `/api/v1/tasks/${second.id}/delete`, {}, { expectedVersion: second.version })).status()).toBe(200);
  expect((await detail(t.lead, parent.id)).children.map((child) => child.id)).toEqual([first.id]);
  expect((await changed(await patch(t.bob, gate, { step: 'next' }))).status).toBe('done');
});

test('AI 팀원이 맡은 업무를 사람이 리뷰로 넘겨도, AI 팀원은 책임자를 바꾸거나 비워서 스스로 통과시킬 수 없다', async () => {
  const t = await team();
  for (const [submitter, next] of [
    [t.carol, t.carol.user.publicId],
    [t.bob, null],
  ] as const) {
    // 사람이 만들고 AI가 맡아 작업한 일반 업무를, 만든 사람(또는 팀장)이 리뷰로 넘긴다.
    let task = await createTask(submitter, t.project, { title: `사람이 넘긴 AI의 업무 ${next === null ? '비움' : '바꿈'}`, ownerId: t.ai.user.publicId });
    task = await changed(await patch(t.ai, task, { status: 'active', result: 'AI가 적은 결과' }));
    task = await changed(await patch(t.ai, task, { step: 'next' }));
    task = await changed(await patch(submitter, task, { step: 'next' }));
    expect([stepKey(task), task.owner?.id]).toEqual(['check', t.ai.user.publicId]);
    await expectGateRefused(t.ai, task);

    // 시작한 업무의 책임자는 AI 팀원이 바꿀 수 없다. 책임자에서 빠져 통과시키는 길을 막는다.
    const moved = await patch(t.ai, task, { ownerId: next });
    await expectError(moved, 400, 'invalid_request');
    expect((await moved.json()).message).toBe('task.owner_by_person');
    await expectGateRefused(t.ai, task);

    // 사람(팀장)이 책임자를 바꿔 주어도, 그 업무에서 작업한 적이 있는 AI 팀원은 통과시킬 수 없다.
    task = await changed(await patch(t.bob, task, { ownerId: t.carol.user.publicId }));
    await expectGateRefused(t.ai, task);
    expect((await changed(await patch(t.lead, task, { step: 'next' }))).status).toBe('done');
  }
});

test('AI 팀원 둘이 한 업무를 주고받아도 그 업무에서 작업한 AI 팀원은 통과시킬 수 없고, 서로 다른 업무의 리뷰는 통과시킨다', async () => {
  const t = await team();
  const other = await agentOf('Codex', t.lead);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, other.user.id]);

  // A가 만들고 B를 책임자로 둔 뒤 A가 작업하고 B가 넘긴다. 만든 A도, 넘긴 B도 통과시킬 수 없다.
  let task = await createTask(t.ai, t.project, { title: 'A가 만들고 B가 맡은 업무', ownerId: other.user.publicId });
  task = await changed(await patch(t.ai, task, { status: 'active', result: 'A가 적은 결과' }));
  task = await changed(await patch(t.ai, task, { step: 'next' }));
  task = await changed(await patch(other, task, { step: 'next' }));
  expect(stepKey(task)).toBe('check');
  await expectGateRefused(t.ai, task);
  await expectGateRefused(other, task);

  // A가 맡아 작업하다 책임자를 B로 바꾸려 하면 거절된다(시작한 업무).
  let mine = await createTask(t.carol, t.project, { title: 'A가 맡아 작업한 업무', ownerId: t.ai.user.publicId });
  mine = await changed(await patch(t.ai, mine, { status: 'active', result: 'A가 적은 결과' }));
  const handed = await patch(t.ai, mine, { result: 'A가 고친 결과', ownerId: other.user.publicId });
  await expectError(handed, 400, 'invalid_request');
  expect((await handed.json()).message).toBe('task.owner_by_person');
  // 사람이 책임자를 B로 바꾸고 B가 넘겨도, 작업한 A는 통과시킬 수 없다.
  mine = await changed(await patch(t.carol, mine, { ownerId: other.user.publicId }));
  mine = await toGate(other, mine);
  await expectGateRefused(t.ai, mine);
  await expectGateRefused(other, mine);

  // 수정 요청의 승인으로도 책임자를 넘기지 못한다. 승인은 승인하는 AI의 권한으로 반영된다.
  let third = await createTask(t.carol, t.project, { title: 'A가 맡은 셋째 업무', ownerId: t.ai.user.publicId });
  third = await changed(await patch(t.ai, third, { status: 'active' }));
  // 승인할 수 없는 요청은 승인할 수 있다고 알리지 않고 결정함에도 넣지 않는다. 그래도 승인을 부르면 AI 팀원에 맞는 사유로 거절된다.
  const request = await askChange(t.dave, third, { ownerId: other.user.publicId });
  const plain = (await detail(t.ai, (await taskWithRequest(t.dave, third, { priority: 'high' })).id)).changeRequests.find((item) => item.state === 'open' && item.id !== request)!.id;
  const seen = (await detail(t.ai, third.id)).changeRequests;
  expect([seen.find((item) => item.id === request)!.canDecide, seen.find((item) => item.id === plain)!.canDecide]).toEqual([false, true]);
  expect((await decisions(t.ai)).request.items.map((item) => item.id)).toEqual([plain]);
  // 사람인 팀장에게는 같은 요청이 승인할 수 있는 것으로 나온다.
  expect((await detail(t.bob, third.id)).changeRequests.find((item) => item.id === request)!.canDecide).toBe(true);
  const approved = await decide(t.ai, request, 'approve');
  await expectError(approved, 400, 'invalid_request');
  expect((await approved.json()).message).toBe('task.owner_by_person');
  expect((await detail(t.ai, third.id)).owner?.id).toBe(t.ai.user.publicId);
  // 지금의 책임자를 그대로 적은 요청과, 시작 전인 업무의 책임자를 바꾸자는 요청은 승인할 수 있다.
  const fresh = await createTask(t.carol, t.project, { title: 'A가 맡은 시작 전의 업무', ownerId: t.ai.user.publicId });
  const early = await askChange(t.dave, fresh, { ownerId: other.user.publicId });
  expect((await detail(t.ai, fresh.id)).changeRequests.find((item) => item.id === early)!.canDecide).toBe(true);
  expect((await changed(await decide(t.ai, early, 'approve'))).owner?.id).toBe(other.user.publicId);

  // 허용: B가 만들고 맡고 넘긴 업무는 손댄 적 없는 A가 통과시킨다. 한 번 되돌린 뒤 다시 온 것도 통과시킨다.
  let theirs = await toGate(other, await createTask(other, t.project, { title: 'B의 업무', ownerId: other.user.publicId }));
  expect((await detail(t.ai, theirs.id)).canAdvance).toBe(true);
  theirs = await changed(await patch(t.ai, theirs, { step: 'back' }));
  theirs = await toGate(other, theirs);
  expect((await detail(t.ai, theirs.id)).canAdvance).toBe(true);
  expect((await decisions(t.ai)).review.items.map((item) => item.id)).toContain(theirs.id);
  theirs = await changed(await patch(t.ai, theirs, { step: 'next' }));
  expect([theirs.status, theirs.history[0]!.byKind]).toEqual(['done', 'agent']);
});

test('사람이 할 일 상태에서 책임자를 바꿔 준 업무도, 전에 맡아 손댄 AI 팀원은 통과시킬 수 없다', async () => {
  const t = await team();
  // AI가 맡아 결과를 적은 뒤(시작 전) 사람이 책임자를 가져가 시작하고 넘긴다.
  let task = await createTask(t.carol, t.project, { title: '전에 AI가 맡았던 업무', ownerId: t.ai.user.publicId, result: '' });
  task = await changed(await patch(t.ai, task, { result: 'AI가 미리 적은 결과' }));
  task = await changed(await patch(t.carol, task, { ownerId: t.carol.user.publicId }));
  task = await toGate(t.carol, task);
  await expectGateRefused(t.ai, task);
  // 손댄 적 없는 AI가 만든 사람도 책임자도 아닌 하위 업무는 통과시킬 수 있다.
  const child = await toGate(t.carol, await createTask(t.carol, t.project, { title: '사람의 하위 업무', parentId: task.id, ownerId: t.carol.user.publicId }));
  expect((await detail(t.ai, child.id)).canAdvance).toBe(true);
  // AI가 만든 하위 업무는 사람이 맡아 넘겨도 통과시킬 수 없다.
  const own = await createTask(t.ai, t.project, { title: 'AI가 만든 업무' });
  const made = await toGate(t.carol, await changed(await patch(t.bob, await createTask(t.ai, t.project, { title: 'AI가 만든 하위 업무', parentId: own.id }), { ownerId: t.carol.user.publicId })));
  await expectGateRefused(t.ai, made);
});

test('AI 팀원은 자기가 리뷰로 넘긴 남의 업무도 통과시킬 수 없다', async () => {
  const t = await team();
  // AI가 만들고 사람이 맡은 업무를 AI가 리뷰로 넘긴다.
  const task = await toGate(t.ai, await createTask(t.ai, t.project, { title: '사람이 맡고 AI가 넘긴 업무', ownerId: t.carol.user.publicId }));
  expect(task.owner?.id).toBe(t.carol.user.publicId);
  expect((await detail(t.ai, task.id)).canAdvance).toBe(false);
  const refused = await patch(t.ai, task, { step: 'next' });
  await expectError(refused, 400, 'invalid_request');
  expect((await refused.json()).message).toBe('task.gate_by_other');
  await expectUntouched(t.ai, task);
  expect((await decisions(t.ai)).review.total).toBe(0);
});

test('AI 팀원은 리뷰 필수 업무의 코드 리뷰와 최종 승인을 판단할 수 없고, 그 업무의 문서 리뷰는 남의 것일 때 통과시킨다', async () => {
  const t = await team();
  let task = await toGate(t.carol, await createTask(t.carol, t.project, { title: '리뷰 필수 업무', ownerId: t.carol.user.publicId, reviewRequired: true }));
  expect(stepKey(task)).toBe('review');

  // 코드 리뷰: 남의 업무여도 사람이 판단한다.
  expect((await detail(t.ai, task.id)).canAdvance).toBe(false);
  for (const step of ['next', 'back']) {
    const refused = await patch(t.ai, task, { step });
    await expectError(refused, 400, 'invalid_request');
    expect((await refused.json()).message).toBe('task.gate_by_person');
  }
  await expectUntouched(t.ai, task);
  expect((await decisions(t.ai)).review.items).toEqual([]);

  // 사람이 코드 리뷰를 통과시키고 책임자가 문서화를 넘기면 문서 리뷰다. AI는 책임자도 넘긴 사람도 아니므로 통과시킬 수 있다.
  task = await changed(await patch(t.bob, task, { step: 'next' }));
  task = await toGate(t.carol, task);
  expect(stepKey(task)).toBe('docreview');
  expect((await detail(t.ai, task.id)).canAdvance).toBe(true);
  expect((await decisions(t.ai)).review.items.map((item) => item.id)).toEqual([task.id]);
  task = await changed(await patch(t.ai, task, { step: 'next' }));
  expect([stepKey(task), task.history[0]!.byKind]).toEqual(['approve', 'agent']);

  // 최종 승인: 소유자와 팀장만 한다.
  expect(task.canAdvance).toBe(false);
  for (const step of ['next', 'back']) {
    const refused = await patch(t.ai, task, { step });
    await expectError(refused, 400, 'invalid_request');
    expect((await refused.json()).message).toBe('task.approve_by_owner');
  }
  await expectUntouched(t.ai, task);
  expect((await decisions(t.ai)).review.items).toEqual([]);
});

test('AI 팀원은 남의 일반 업무의 리뷰를 되돌리고 통과시킬 수 있고, 이력에 AI가 한 것으로 남는다', async () => {
  const t = await team();
  let task = await toGate(t.carol, await createTask(t.carol, t.project, { title: '사람의 일반 업무', ownerId: t.carol.user.publicId }));

  expect((await detail(t.ai, task.id)).canAdvance).toBe(true);
  const mine = await decisions(t.ai);
  expect(mine.review.items).toEqual([expect.objectContaining({ id: task.id, by: { id: t.carol.user.publicId, displayName: t.carol.user.displayName, kind: 'human' } })]);

  // 되돌리기.
  task = await changed(await patch(t.ai, task, { step: 'back' }));
  expect([task.status, stepKey(task)]).toEqual(['active', 'work']);
  expect(task.history[0]).toMatchObject({ by: t.ai.user.displayName, byKind: 'agent' });
  expect((await decisions(t.ai)).review.total).toBe(0);

  // 책임자가 다시 넘기고 AI가 통과시킨다.
  task = await toGate(t.carol, task);
  task = await changed(await patch(t.ai, task, { step: 'next' }));
  expect(task.status).toBe('done');
  // 사람이 읽는 이력에서 통과시킨 쪽이 AI임이 드러난다. 사람이 넘긴 기록은 사람으로 남는다.
  expect(task.history[0]).toMatchObject({ by: t.ai.user.displayName, byKind: 'agent' });
  expect(task.history[1]).toMatchObject({ by: t.carol.user.displayName, byKind: 'human' });
  // 사람에게 보이는 상세에서도 같다.
  expect((await detail(t.lead, task.id)).history[0]).toMatchObject({ by: t.ai.user.displayName, byKind: 'agent' });
});

test('AI 팀원은 자기 업무에 온 수정 요청을 승인할 수 있지만 반려할 수 없고, 사람인 팀장이 반려한다', async () => {
  const t = await team();
  const task = await createTask(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });
  const first = await askChange(t.carol, task, { title: 'AI의 업무 고침' });

  let seen = (await detail(t.ai, task.id)).changeRequests.find((item) => item.id === first)!;
  expect([seen.canDecide, seen.canReject, seen.requestedBy.kind]).toEqual([true, false, 'human']);
  expect((await decisions(t.ai)).request.items.map((item) => item.id)).toEqual([first]);

  // 반려는 거절되고 요청은 열린 채로 남는다.
  await expect(rejectInDb(t.ai, first)).rejects.toMatchObject(refusedWith('task.reject_by_person'));
  // 워커 주소에는 반려하는 경로가 없다.
  await expectError(await decide(t.ai, first, 'reject'), 404, 'invalid_request');
  expect((await owner.query('select state, decided_by from mandu.task_change_requests where public_id = $1', [first])).rows[0]).toEqual({ state: 'open', decided_by: null });
  await expectUntouched(t.ai, task);

  // 사람인 팀장은 AI가 책임자인 업무에 온 요청을 반려할 수 있다.
  seen = (await detail(t.bob, task.id)).changeRequests.find((item) => item.id === first)!;
  expect([seen.canDecide, seen.canReject]).toEqual([true, true]);
  const rejected = await changed(await decide(t.bob, first, 'reject'));
  expect(rejected.changeRequests.find((item) => item.id === first)).toMatchObject({ state: 'rejected', decidedBy: t.bob.user.displayName, decidedByKind: 'human' });
  expect(rejected.title).toBe('AI의 업무');

  // 승인은 된다. 누가 승인했는지와 누구의 요청인지가 종류와 함께 남는다.
  const second = await askChange(t.carol, rejected, { title: 'AI의 업무를 요청대로 고침' });
  const approved = await changed(await decide(t.ai, second, 'approve'));
  expect(approved.title).toBe('AI의 업무를 요청대로 고침');
  expect(approved.changeRequests.find((item) => item.id === second)).toMatchObject({ state: 'approved', decidedBy: t.ai.user.displayName, decidedByKind: 'agent' });
  expect(approved.history[0]).toMatchObject({ by: t.ai.user.displayName, byKind: 'agent', requestedBy: t.carol.user.displayName, requestedByKind: 'human' });

  // 남의 업무에 온 요청은 AI가 승인도 반려도 할 수 없다(고칠 수 없는 업무다).
  const others = await createTask(t.carol, t.project, { title: '캐럴의 업무', ownerId: t.carol.user.publicId });
  const third = await askChange(t.carol, await createTask(t.lead, t.project, { title: '소유자의 업무', ownerId: t.lead.user.publicId }), { priority: 'high' });
  await expectError(await decide(t.ai, third, 'approve'), 403, 'forbidden');
  await expect(rejectInDb(t.ai, third)).rejects.toMatchObject(DENIED);

  // AI가 남의 업무에 올린 요청은 스스로 거둘 수 있다. 사람이 승인하면 이력에 AI의 요청으로 남는다.
  const mine = await askChange(t.ai, others, { priority: 'urgent' });
  const sent = await decisions(t.ai);
  expect(sent.sent.items.map((item) => item.id)).toEqual([mine]);
  expect((await changed(await decide(t.ai, mine, 'cancel'))).changeRequests.find((item) => item.id === mine)!.state).toBe('canceled');
  const again = await askChange(t.ai, others, { priority: 'low' });
  const applied = await changed(await decide(t.carol, again, 'approve'));
  expect(applied.history[0]).toMatchObject({ byKind: 'human', requestedBy: t.ai.user.displayName, requestedByKind: 'agent' });
  expect(applied.changeRequests.find((item) => item.id === again)!.requestedBy).toEqual({ id: t.ai.user.publicId, displayName: t.ai.user.displayName, kind: 'agent' });
});

test('업무 상세가 AI 팀원에게 알려 주는 넘길 수 있는지와 승인, 반려할 수 있는지는 실제 결과와 같고, 결정함도 같은 것을 모은다', async () => {
  const t = await team();
  const own = await toGate(t.ai, await createTask(t.ai, t.project, { title: '1 AI가 맡아 리뷰 중', ownerId: t.ai.user.publicId }));
  const handed = await toGate(t.ai, await createTask(t.ai, t.project, { title: '2 사람이 맡고 AI가 넘김', ownerId: t.carol.user.publicId }));
  const plain = await toGate(t.carol, await createTask(t.carol, t.project, { title: '3 사람의 일반 리뷰', ownerId: t.carol.user.publicId }));
  const strict = await toGate(t.carol, await createTask(t.carol, t.project, { title: '4 리뷰 필수의 코드 리뷰', ownerId: t.carol.user.publicId, reviewRequired: true }));
  let docs = await toGate(t.carol, await createTask(t.carol, t.project, { title: '5 리뷰 필수의 문서 리뷰', ownerId: t.carol.user.publicId, reviewRequired: true }));
  docs = await toGate(t.carol, await changed(await patch(t.bob, docs, { step: 'next' })));
  let approve = await toGate(t.carol, await createTask(t.carol, t.project, { title: '6 리뷰 필수의 최종 승인', ownerId: t.carol.user.publicId, reviewRequired: true }));
  approve = await toGate(t.carol, await changed(await patch(t.bob, approve, { step: 'next' })));
  approve = await changed(await patch(t.bob, approve, { step: 'next' }));
  const working = await changed(await patch(t.ai, await createTask(t.ai, t.project, { title: '7 AI가 작업 중', ownerId: t.ai.user.publicId }), { status: 'active' }));
  const theirs = await changed(await patch(t.carol, await createTask(t.carol, t.project, { title: '8 사람이 작업 중', ownerId: t.carol.user.publicId }), { status: 'active' }));
  const held = await toGate(t.carol, await createTask(t.carol, t.project, { title: '9 보류한 사람의 리뷰', ownerId: t.carol.user.publicId }));
  expect((await write(t.bob.context, `/api/v1/tasks/${held.id}/hold`, { reason: '기다림' }, { expectedVersion: held.version })).status()).toBe(200);
  expect([stepKey(docs), stepKey(approve)]).toEqual(['docreview', 'approve']);
  const all = [own, handed, plain, strict, docs, approve, working, theirs, held];

  // 수정 요청: AI의 업무에 온 것 둘, 사람의 업무에 온 것 하나.
  const toOwn = await askChange(t.carol, working, { priority: 'high' });
  const toOwnAgain = await askChange(t.dave, working, { priority: 'low' });
  const toTheirs = await askChange(t.dave, theirs, { priority: 'high' });

  const details = await Promise.all(all.map((task) => detail(t.ai, task.id)));
  expect(details.filter((task) => task.canAdvance).map((task) => task.title)).toEqual(['3 사람의 일반 리뷰', '5 리뷰 필수의 문서 리뷰', '7 AI가 작업 중']);

  // 결정함: 넘길 수 있는 판단 단계의 업무와 승인할 수 있는 요청이 그대로 나온다.
  const mine = await decisions(t.ai);
  expect(mine.review.items.map((item) => item.id).sort()).toEqual([plain.id, docs.id].sort());
  expect(mine.request.items.map((item) => item.id).sort()).toEqual([toOwn, toOwnAgain].sort());
  // 위쪽 줄의 개수는 화면이 읽는 값이다. AI 팀원의 브라우저 세션으로도 읽을 수 있다.
  expect((await (await t.ai.browser.get('/api/v1/decisions/count')).json()).count).toBe(4);

  // 없다고 한 것은 넘기기도 되돌리기도 거절되고 업무가 그대로다.
  for (const task of details.filter((item) => !item.canAdvance)) {
    for (const step of ['next', 'back']) expect((await patch(t.ai, task, { step })).ok(), `${task.title} ${step}`).toBe(false);
    expect((await detail(t.ai, task.id)).version, task.title).toBe(task.version);
  }
  // 할 수 있다고 한 것은 된다. 판단 단계에서는 되돌리기와 통과를 하나씩, 작업 단계에서는 넘기기를 해 본다.
  const able = new Map(details.filter((item) => item.canAdvance).map((item) => [item.id, item]));
  expect((await changed(await patch(t.ai, able.get(plain.id)!, { step: 'back' }))).status).toBe('active');
  expect(stepKey(await changed(await patch(t.ai, able.get(docs.id)!, { step: 'next' })))).toBe('approve');
  expect(stepKey(await changed(await patch(t.ai, able.get(working.id)!, { step: 'next' })))).toBe('work');

  const requests = (await Promise.all([working, theirs].map((task) => detail(t.ai, task.id)))).flatMap((task) => task.changeRequests);
  expect(requests.map((item) => [item.id, item.canDecide, item.canReject]).sort()).toEqual(
    [
      [toOwn, true, false],
      [toOwnAgain, true, false],
      [toTheirs, false, false],
    ].sort(),
  );
  for (const item of requests) {
    expect(await rejectInDb(t.ai, item.id).then(() => true, () => false), `${item.id} 반려`).toBe(item.canReject);
    expect((await decide(t.ai, item.id, 'approve')).ok(), `${item.id} 승인`).toBe(item.canDecide);
  }
});

const addAgentPath = (t: Team, target: Who) => `/api/v1/projects/${t.project.publicId}/members/${target.user.publicId}/add-my-agent`;

test('소유자와 팀장이 내 AI를 바로 추가하면 팀원으로 참여하고 추가한 사람과 대상이 한 번만 남는다', async () => {
  const t = await team();
  for (const manager of [t.lead, t.bob]) {
    const ai = await agentOf('내 AI', manager);
    const path = addAgentPath(t, ai);
    const { version } = await projectDetail(manager.context, t.project.publicId);
    // 이전 초대는 더 이상 수락할 수 없고, 새로 추가한 사람의 이름으로 기록이 남는다.
    expect((await invite(manager === t.lead ? t.bob : t.lead, t.project, ai.user, 'member')).status()).toBe(201);
    const [old] = await invitationsOf(manager);
    const options = { expectedVersion: version, operationId: randomUUID() };
    const added = await write(manager.context, path, {}, options);
    expect(added.status(), await added.text()).toBe(200);
    expect((await added.json()).project.version).toBe(version + 1);
    expect(await storedRole(t.project, ai.user)).toEqual({ role: 'member', state: 'active' });
    expect(await invitationsOf(manager)).toEqual([]);
    await expectError(await write(manager.context, `/api/v1/invitations/${old!.id}/accept`), 403, 'forbidden');
    expect((await write(manager.context, path, {}, options)).status()).toBe(200);
    await expectError(await write(manager.context, path, {}, { expectedVersion: version }), 409, 'version_conflict');
    await expectError(await write(manager.context, path, {}, { expectedVersion: version + 1 }), 400, 'invalid_request');
    expect((await projectDetail(manager.context, t.project.publicId)).version).toBe(version + 1);
    const log = await owner.query("select invited_by, role from mandu.invitations where project_id = $1 and target_user_id = $2 and state = 'accepted'", [t.project.id, ai.user.id]);
    expect(log.rows).toEqual([{ invited_by: manager.user.id, role: 'member' }]);
  }
});

test('내 AI 바로 추가는 초대 권한이 있는 사람만 활성 프로젝트에서 할 수 있고 거절되면 구성원과 초대가 그대로다', async ({ request: anonymous }) => {
  const t = await team();
  const outsider = await person('외부인');
  const mine = await agentOf('내 AI', t.lead);
  const others = await agentOf('다른 AI', t.bob);
  const disabled = await agentOf('정지된 AI', t.lead);
  await setAccountRights(migratorDb, disabled.user.publicId, { disabled: true });
  const before = await projectDetail(t.lead.context, t.project.publicId);
  const options = { expectedVersion: before.version };
  const path = addAgentPath(t, mine);
  await expectError(await write(anonymous, path, {}, options), 401, 'unauthenticated');
  for (const actor of [outsider, t.carol]) {
    const own = await agentOf('담당 AI', actor);
    await expectError(await write(actor.context, addAgentPath(t, own), {}, options), 403, 'forbidden');
  }
  for (const target of [others, disabled, outsider]) {
    await expectError(await write(t.lead.context, addAgentPath(t, target), {}, options), 403, 'forbidden');
  }
  // 남이 책임지는 기존 구성원도 내 AI로 지정할 수 없다.
  await expectError(await write(t.bob.context, addAgentPath(t, t.ai), {}, options), 403, 'forbidden');
  await expectError(await write(t.ai.browser, path, {}, options), 400, 'invalid_request');
  await expect(inDb(t.ai, 'select mandu.add_my_agent($1, $2, $3)', [t.project.publicId, mine.user.publicId, before.version])).rejects.toMatchObject(DENIED);
  await expectError(await write(t.lead.context, `${path}?role=admin`, {}, options), 400, 'invalid_request');
  await expectError(await write(t.lead.context, path, { role: 'admin' }, options), 400, 'invalid_request');
  await expectError(await write(t.lead.context, path, {}, { expectedVersion: before.version + 1 }), 409, 'version_conflict');
  expect(await projectDetail(t.lead.context, t.project.publicId)).toEqual(before);
  expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/archive`, {}, options)).status()).toBe(200);
  const archived = await projectDetail(t.lead.context, t.project.publicId);
  await expectError(await write(t.lead.context, path, {}, { expectedVersion: archived.version }), 403, 'forbidden');
  expect(await projectDetail(t.lead.context, t.project.publicId)).toEqual(archived);
  expect((await owner.query('select id from mandu.invitations where project_id = $1', [t.project.id])).rows).toEqual([]);
});

test('AI 팀원에게 온 초대는 책임지는 사람만 보고 수락하며, AI 계정과 다른 사람은 수락도 거절도 할 수 없다', async () => {
  const t = await team();
  // 책임지는 사람은 그 프로젝트의 구성원이 아니어도 된다.
  const boss = await person('책임지는 사람');
  const newcomer = await agentOf('새 AI', boss);

  expect((await invite(t.lead, t.project, newcomer.user, 'member')).status()).toBe(201);
  const { rows } = await owner.query<{ public_id: string }>("select public_id from mandu.invitations where target_user_id = $1 and state = 'open'", [newcomer.user.id]);
  const invitationId = rows[0]!.public_id;

  // AI 계정 자신에게는 받은 초대가 나오지 않고, 스스로 수락하거나 거절하면 고정된 사유로 거절된다.
  expect(await invitationsOf(newcomer)).toEqual([]);
  for (const fn of ['mandu.accept_invitation', 'mandu.decline_invitation']) {
    await expect(inDb(newcomer, `select ${fn}($1)`, [invitationId])).rejects.toMatchObject(refusedWith('invitation.by_manager'));
  }
  // 책임지는 사람이 아닌 사람(그 프로젝트의 팀원, 다른 AI의 책임자)에게는 보이지 않고, 없는 초대와 같은 답을 받는다.
  for (const other of [t.carol, t.bob, t.ai]) {
    expect((await invitationsOf(other)).map((item) => item.id)).not.toContain(invitationId);
    for (const verb of ['accept', 'decline'] as const) {
      if (other === t.ai) await expect(inDb(other, `select mandu.${verb}_invitation($1)`, [invitationId])).rejects.toMatchObject(DENIED);
      else await expectError(await write(other.context, `/api/v1/invitations/${invitationId}/${verb}`), 403, 'forbidden');
    }
  }
  expect(await storedRole(t.project, newcomer.user)).toBeNull();
  expect((await owner.query('select state from mandu.invitations where public_id = $1', [invitationId])).rows[0]).toEqual({ state: 'open' });

  // 책임지는 사람의 받은 초대에는 누구에게 온 것인지와 함께 나온다.
  expect(await invitationsOf(boss)).toEqual([
    expect.objectContaining({ id: invitationId, projectName: t.project.name, role: 'member', invitedByKind: 'human', for: { id: newcomer.user.publicId, displayName: newcomer.user.displayName, kind: 'agent' } }),
  ]);
  const accepted = await write(boss.context, `/api/v1/invitations/${invitationId}/accept`);
  expect(accepted.status(), await accepted.text()).toBe(200);
  // 들어간 것은 AI 계정이고, 수락한 사람은 구성원이 되지 않는다.
  expect(await storedRole(t.project, newcomer.user)).toEqual({ role: 'member', state: 'active' });
  expect(await storedRole(t.project, boss.user)).toBeNull();
  await expectError(await boss.context.get(`/api/v1/projects/${t.project.publicId}`), 403, 'forbidden');
  expect((await projectDetail(newcomer.browser, t.project.publicId)).members.map((member) => member.id)).toContain(newcomer.user.publicId);

  // 거절도 책임지는 사람이 한다.
  const second = await agentOf('둘째 AI', boss);
  expect((await invite(t.bob, t.project, second.user, 'member')).status()).toBe(201);
  const pending = await invitationsOf(boss);
  expect(pending.map((item) => item.for?.id)).toEqual([second.user.publicId]);
  expect((await write(boss.context, `/api/v1/invitations/${pending[0]!.id}/decline`)).status()).toBe(200);
  expect((await owner.query('select state from mandu.invitations where public_id = $1', [pending[0]!.id])).rows[0]).toEqual({ state: 'declined' });
  expect(await storedRole(t.project, second.user)).toBeNull();
});

test('AI 팀원은 팀장으로 초대하거나 팀장으로 바꿀 수 없고 소유권도 받을 수 없다. 제외는 소유자와 팀장이 한다', async () => {
  const t = await team();
  const outside = await agentOf('밖의 AI', t.lead);

  // 팀장으로 초대.
  const invited = await invite(t.lead, t.project, outside.user, 'admin');
  await expectError(invited, 400, 'invalid_request');
  expect((await invited.json()).message).toBe('project.agent_role');
  expect((await owner.query('select 1 from mandu.invitations where target_user_id = $1', [outside.user.id])).rowCount).toBe(0);

  // 역할을 팀장으로 바꾸기.
  const before = await projectDetail(t.lead.context, t.project.publicId);
  const promoted = await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/members/${t.ai.user.publicId}/role`, { role: 'admin' }, { expectedVersion: before.version });
  await expectError(promoted, 400, 'invalid_request');
  expect((await promoted.json()).message).toBe('project.agent_role');
  // 팀장은 팀장 역할을 줄 수 없으므로 사람에게 하듯 권한 없음으로 거절된다.
  await expectError(await write(t.bob.context, `/api/v1/projects/${t.project.publicId}/members/${t.ai.user.publicId}/role`, { role: 'admin' }, { expectedVersion: before.version }), 403, 'forbidden');

  // 소유권 넘기기.
  const offered = await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/members/${t.ai.user.publicId}/transfer`, {}, { expectedVersion: before.version });
  await expectError(offered, 400, 'invalid_request');
  expect((await offered.json()).message).toBe('project.agent_role');
  expect((await owner.query("select 1 from mandu.invitations where project_id = $1 and role = 'owner'", [t.project.id])).rowCount).toBe(0);

  expect(await storedRole(t.project, t.ai.user)).toEqual({ role: 'member', state: 'active' });
  expect((await projectDetail(t.lead.context, t.project.publicId)).version).toBe(before.version);

  // 함수를 거치지 않고 구성원 행을 직접 고쳐도 AI 계정은 팀원이 아닌 역할을 가질 수 없다.
  await expect(owner.query("update mandu.memberships set role = 'admin' where project_id = $1 and user_id = $2", [t.project.id, t.ai.user.id])).rejects.toThrow(/project\.agent_role/);
  await expect(owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'admin')", [t.project.id, outside.user.id])).rejects.toThrow(/project\.agent_role/);

  // 팀장도 AI 팀원을 제외할 수 있다. 제외하면 다음 요청부터 거절된다.
  const removed = await write(t.bob.context, `/api/v1/projects/${t.project.publicId}/members/${t.ai.user.publicId}/remove`, {}, { expectedVersion: before.version });
  expect(removed.status(), await removed.text()).toBe(200);
  expect(await storedRole(t.project, t.ai.user)).toEqual({ role: 'member', state: 'removed' });
  await expectError(await t.ai.browser.get(`/api/v1/projects/${t.project.publicId}`), 403, 'forbidden');
  await expectError(await t.ai.context.get(`/worker/v1/projects/${t.project.publicId}/tasks`), 403, 'forbidden');
});

test('AI 팀원은 프로젝트를 만들거나 나갈 수 없고, 구성원과 프로젝트, 남의 업무를 바꾸는 동작이 모두 거절된다', async () => {
  const t = await team();
  const before = await projectDetail(t.lead.context, t.project.publicId);
  const project = t.project.publicId;
  const version = before.version;

  // 워커 주소에는 아래 동작의 경로가 없다. 그래도 DB 함수가 AI 계정을 거절하는지 직접 불러 확인한다(경로가 생겨도 열리지 않는다).
  // 프로젝트 만들기. AI 계정에는 그 권한을 줄 수도 없다.
  await expect(inDb(t.ai, "select mandu.create_project('AI가 만든 프로젝트', 'Asia/Seoul')")).rejects.toMatchObject(DENIED);
  await expect(setAccountRights(migratorDb, t.ai.user.publicId, { canCreateProjects: true })).rejects.toThrow(/AI teammate/);
  await expect(setAccountRights(migratorDb, t.ai.user.publicId, { isInstallAdmin: true })).rejects.toThrow(/AI teammate/);
  await expect(owner.query('update mandu.users set can_create_projects = true where id = $1', [t.ai.user.id])).rejects.toThrow(/users_agent_no_install_rights_check/);
  expect((await owner.query('select 1 from mandu.projects where owner_id = $1', [t.ai.user.id])).rowCount).toBe(0);

  // 나가기. 나갈 수 있는지를 알려 주는 값도 같은 답이다(화면은 이 값으로 단추를 보인다).
  await expect(inDb(t.ai, 'select mandu.leave_project($1, $2)', [project, version])).rejects.toMatchObject(refusedWith('project.agent_leave'));
  expect(await storedRole(t.project, t.ai.user)).toEqual({ role: 'member', state: 'active' });
  const canLeave = async (who: Who) => ((await (await who.browser.get(`/api/v1/projects/${project}`)).json()).project as { canLeave: boolean }).canLeave;
  expect([await canLeave(t.ai), await canLeave(t.carol), await canLeave(t.bob), await canLeave(t.lead)]).toEqual([false, true, true, false]);

  // 초대, 보낸 초대 보기, 역할 변경, 제외, 소유권, 보관.
  const stranger = await person('초대할 사람');
  await expect(inDb(t.ai, 'select mandu.invite($1, $2, $3)', [project, stranger.user.publicId, 'member'])).rejects.toMatchObject(DENIED);
  await expectError(await t.ai.browser.get(`/api/v1/projects/${project}/invitations`), 403, 'forbidden');
  await expect(inDb(t.ai, 'select mandu.change_role($1, $2, $3, $4)', [project, t.carol.user.publicId, 'admin', version])).rejects.toMatchObject(DENIED);
  await expect(inDb(t.ai, 'select mandu.remove_member($1, $2, $3)', [project, t.carol.user.publicId, version])).rejects.toMatchObject(DENIED);
  await expect(inDb(t.ai, 'select mandu.offer_ownership($1, $2, $3)', [project, t.carol.user.publicId, version])).rejects.toMatchObject(DENIED);
  await expect(inDb(t.ai, "select mandu.set_project_state($1, 'archived', $2)", [project, version])).rejects.toMatchObject(DENIED);
  expect((await owner.query('select 1 from mandu.invitations where project_id = $1', [t.project.id])).rowCount).toBe(0);
  const after = await projectDetail(t.lead.context, t.project.publicId);
  expect([after.version, after.state, after.members.length]).toEqual([before.version, 'active', before.members.length]);

  // 남의 업무: 직접 고치기, 시작, 삭제, 보류, 취소. 자기 업무의 삭제와 보류와 취소도 팀장 이상만 한다.
  const theirs = await createTask(t.carol, t.project, { title: '사람의 업무', ownerId: t.carol.user.publicId });
  const mine = await createTask(t.ai, t.project, { title: 'AI의 업무', ownerId: t.ai.user.publicId });
  expect((await detail(t.ai, theirs.id)).canEdit).toBe(false);
  await expectError(await patch(t.ai, theirs, { title: 'AI가 고친 제목' }), 403, 'forbidden');
  await expectError(await patch(t.ai, theirs, { status: 'active' }), 403, 'forbidden');
  for (const task of [theirs, mine]) {
    await expect(inDb(t.ai, 'select mandu.delete_task($1, $2)', [task.id, task.version])).rejects.toMatchObject(DENIED);
    await expect(inDb(t.ai, 'select mandu.hold_task($1, $2, $3, true)', [task.id, task.version, 'AI가 보류'])).rejects.toMatchObject(DENIED);
    await expect(inDb(t.ai, 'select mandu.close_or_reopen_task($1, $2, $3, false)', [task.id, task.version, 'AI가 취소'])).rejects.toMatchObject(DENIED);
    await expectUntouched(t.lead, task);
  }
  // 자기 업무를 고치고 시작하는 것은 된다.
  expect((await changed(await patch(t.ai, mine, { title: 'AI가 고친 자기 업무', status: 'active' }))).status).toBe('active');
});

test('책임지는 사람이 정지되거나 없으면 AI 팀원의 요청이 거절되고, 다시 정하면 된다', async () => {
  const t = await team();
  const boss = await person('책임지는 사람');
  const ai = await agentOf('맡긴 AI', boss);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, ai.user.id]);
  const task = await createTask(ai, t.project, { title: '정지 전에 만든 업무', ownerId: ai.user.publicId });

  // 책임지는 사람을 정지하면 AI 계정의 세션과 토큰이 남아 있어도 다음 요청부터 거절된다.
  await setAccountRights(migratorDb, boss.user.publicId, { disabled: true });
  await expectError(await ai.browser.get('/api/v1/me'), 401, 'unauthenticated');
  await expectError(await ai.browser.get('/api/v1/projects'), 401, 'unauthenticated');
  await expectError(await ai.context.get('/worker/v1/me'), 401, 'unauthenticated');
  await expectError(await patch(ai, task, { title: '정지 뒤에 고친 제목' }), 401, 'unauthenticated');
  expect((await detail(t.lead, task.id)).title).toBe('정지 전에 만든 업무');
  // 세션과 토큰의 조회를 지나친 요청도 DB 함수가 거절한다. 앱 계정으로 그 사용자의 범위를 직접 걸어 확인한다.
  await expect(inDb(ai, 'select mandu.my_decision_count()')).rejects.toMatchObject(DENIED);
  // AI 계정은 로그인 서버의 로그인으로 들어올 수 없다.
  const subject = (await owner.query<{ subject: string }>('select subject from mandu.users where id = $1', [t.ai.user.id])).rows[0]!.subject;
  expect(await signIn(app, { issuer: AGENT_ISSUER, subject, displayName: '가로챈 이름' })).toBeNull();
  expect((await owner.query('select display_name from mandu.users where id = $1', [t.ai.user.id])).rows[0]).toEqual({ display_name: t.ai.user.displayName });

  // 정지를 풀면 다시 된다.
  await setAccountRights(migratorDb, boss.user.publicId, { disabled: false });
  expect((await ai.browser.get('/api/v1/me')).status()).toBe(200);
  expect((await ai.context.get('/worker/v1/me')).status()).toBe(200);

  // 책임지는 사람이 없는 AI 계정은 거절되고, 운영자가 정하면 된다.
  const orphan = await agentOf('책임자 없는 AI', null);
  await expectError(await orphan.browser.get('/api/v1/me'), 401, 'unauthenticated');
  await expectError(await orphan.context.get('/worker/v1/me'), 401, 'unauthenticated');
  expect((await listAccounts(migratorDb)).find((account) => account.id === orphan.user.publicId)).toMatchObject({ kind: 'agent', managedBy: null });
  // 책임지는 사람은 사람 계정이어야 한다. AI 계정이나 정지된 계정으로는 정할 수 없고, 사람 계정에는 책임지는 사람을 둘 수 없다.
  await expect(setAgentManager(migratorDb, orphan.user.publicId, ai.user.publicId)).rejects.toThrow(/human account/);
  await expect(owner.query('update mandu.users set managed_by = $2 where id = $1', [orphan.user.id, ai.user.id])).rejects.toThrow(/users_managed_by_fkey/);
  await expect(setAgentManager(migratorDb, t.carol.user.publicId, boss.user.publicId)).rejects.toThrow(/No such AI teammate/);
  await expect(owner.query('update mandu.users set managed_by = $2 where id = $1', [t.carol.user.id, boss.user.id])).rejects.toThrow(/users_manager_only_for_agent_check/);
  // 앱 계정으로는 책임지는 사람을 바꿀 수 없다.
  await expect(setAgentManager(appDb, orphan.user.publicId, boss.user.publicId)).rejects.toThrow(/permission denied/);
  await expectError(await orphan.browser.get('/api/v1/me'), 401, 'unauthenticated');

  await setAgentManager(migratorDb, orphan.user.publicId, boss.user.publicId);
  expect((await (await orphan.browser.get('/api/v1/me')).json()).user).toMatchObject({ id: orphan.user.publicId, kind: 'agent' });
  expect((await (await orphan.context.get('/worker/v1/me')).json()).account).toEqual({ id: orphan.user.publicId, displayName: orphan.user.displayName, kind: 'agent', managedBy: { displayName: boss.user.displayName } });
  expect((await listAccounts(migratorDb)).find((account) => account.id === orphan.user.publicId)).toMatchObject({ managedBy: boss.user.displayName });
});

test('운영자는 세션 없이 AI 팀원 계정만 만든다. 같은 이름, 틀린 책임자, 앱 계정으로는 만들 수 없고 초대받기 전에는 아무 프로젝트도 보이지 않는다', async () => {
  const boss = await person('책임지는 사람');
  const name = `codex-${randomUUID().slice(0, 8)}`;
  const id = await createAgentAccount(migratorDb, name, 'Codex', boss.user.publicId);
  expect((await listAccounts(migratorDb)).find((account) => account.id === id)).toMatchObject({ displayName: 'Codex', kind: 'agent', managedBy: boss.user.displayName, lastLoginAt: null });
  const { rows } = await owner.query('select (select count(*)::int from mandu.sessions s where s.user_id = u.id) as sessions, (select count(*)::int from mandu.agent_devices d where d.user_id = u.id) as devices, (select count(*)::int from mandu.memberships m where m.user_id = u.id) as projects from mandu.users u where u.public_id = $1', [id]);
  expect(rows[0]).toEqual({ sessions: 0, devices: 0, projects: 0 });
  await expect(createAgentAccount(migratorDb, name, '다른 이름', boss.user.publicId)).rejects.toThrow(/이미 있습니다/);
  expect((await listAccounts(migratorDb)).find((account) => account.id === id)!.displayName).toBe('Codex');
  for (const manager of [id, randomUUID(), 'not-a-code']) await expect(createAgentAccount(migratorDb, `${name}x`, 'Codex', manager), manager).rejects.toThrow(/책임지는 사람/);
  for (const label of ['Co\u200bdex', '\u202eCodex', 'Codex\u2066', 'Co\ndex']) await expect((async () => createAgentAccount(migratorDb, `${name}v`, label, boss.user.publicId))(), JSON.stringify(label)).rejects.toThrow(/표시 이름/);
  await expect((async () => createAgentAccount(migratorDb, '../x', 'Codex', boss.user.publicId))()).rejects.toThrow(/이름은/);
  // 앱 계정에는 사람 계정도 보이지 않고 계정을 만들 권한도 없다.
  await expect(createAgentAccount(appDb, `${name}y`, 'Codex', boss.user.publicId)).rejects.toThrow();
  await expect(app.query("insert into mandu.users (issuer, subject, display_name, kind) values ($1, $2, 'x', 'agent')", [AGENT_ISSUER, `${name}z`])).rejects.toThrow(/permission denied/);
  expect((await owner.query('select 1 from mandu.users where subject like $1', [`${name}_`])).rows).toEqual([]);
});
