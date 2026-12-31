import { notices, markRead } from './notifications.js';
import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { createPool, type Pool, setAgentManager, withScope } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, projectDetail, write } from './http.js';

/* AI 팀원의 결정 요청과 책임지는 사람의 답변.
   - 자기가 책임자인 진행 중 업무에만 올리고, 답할 사람이 구성원이 아니면 올리지 못한다.
   - 답변은 그 AI를 책임지는 사람만 한다. AI, 소유자와 팀장, 바깥 사람은 하지 못한다.
   - 사용자가 본 것과 다른 내용에 답이 붙지 않고, 한 요청에는 한 번만 답한다.
   - 작업이 멈춘 요청이 있으면 리뷰로 넘기지 못한다. 취소, 책임자 변경, 책임지는 사람의 변경 뒤에 남는 것이 없다.
   다른 시험과 계정을 함께 쓰지 않는다. */

const secret = apiServerEnv.MANDU_SESSION_SECRET!;
let owner: Pool;
let appPool: Pool;
const contexts: APIRequestContext[] = [];

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
  appPool = createPool({ ...appDb, max: 2 });
});

test.afterAll(async () => {
  await Promise.all(contexts.map((context) => context.dispose()));
  await Promise.all([owner.end(), appPool.end()]);
});

interface Human {
  user: SeededUser;
  context: APIRequestContext;
}
interface Agent {
  user: SeededUser;
  /** 토큰만 싣는 워커 주소의 요청. */
  worker: APIRequestContext;
  /** AI 계정의 브라우저 세션. */
  browser: APIRequestContext;
}

async function open(headers: Record<string, string>): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL: apiUrl, extraHTTPHeaders: headers });
  contexts.push(context);
  return context;
}
async function human(label: string): Promise<Human> {
  const user = await addSignedInUser(owner, label, secret);
  return { user, context: await open({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` }) };
}
async function agent(label: string, managerId: string): Promise<Agent> {
  const user = await addSignedInAgent(owner, label, secret, managerId);
  return { user, worker: await open(bearer(user.agentToken!)), browser: await open({ cookie: `${SESSION_COOKIE}=${user.sessionToken}` }) };
}

interface Team {
  project: SeededProject;
  lead: Human;
  bob: Human;
  /** AI를 책임지는 팀원. 소유자나 팀장이 아니다. */
  carol: Human;
  ai: Agent;
}

async function team(): Promise<Team> {
  const [lead, bob, carol] = await Promise.all([human('소유자'), human('팀장'), human('팀원 캐럴')]);
  const ai = await agent('Claude', carol.user.id);
  const project = await addProject(owner, `결정 요청 ${randomUUID().slice(0, 8)}`, lead.user.id, { [bob.user.id]: 'admin', [carol.user.id]: 'member', [ai.user.id]: 'member' });
  return { project, lead, bob, carol, ai };
}

interface Decision {
  id: string;
  version: number;
  state: string;
  question: string;
  recommended: number;
  blocking: boolean;
  notes: Array<{ kind: string; body: string; by: { id: string } }>;
  answer: { option: number | null; text: string; comment: string | null; by: { id: string; kind: string }; byManager: boolean } | null;
  answerer: string | null;
  canAnswer: boolean;
}
interface Task {
  id: string;
  version: number;
  status: string;
  stepPosition: number | null;
  decisionPending: boolean;
  decisions: Decision[];
  agentDecisions: Array<{ content: string; reason: string; by: { id: string; kind: string } }>;
  history: Array<{ by: string | null; byKind: string | null; device: string | null; changes: Record<string, { from: unknown; to: unknown }> }>;
}

const post = (who: Agent, path: string, params: unknown, operationId: string = randomUUID()) => who.worker.post(`/worker/v1${path}`, { data: { update: { operationId, expectedVersion: 0 }, params } });
const patchBy = (context: APIRequestContext, base: string, task: { id: string; version: number }, params: Record<string, unknown>) =>
  context.patch(`${base}/tasks/${task.id}`, { headers: base === '/api/v1' ? { origin: apiUrl } : {}, data: { update: { operationId: randomUUID(), expectedVersion: task.version }, params } });
const patch = (who: Agent, task: { id: string; version: number }, params: Record<string, unknown>) => patchBy(who.worker, '/worker/v1', task, params);

async function taskOf(response: APIResponse, status = 200): Promise<Task> {
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json()).task as Task;
}
async function reasonOf(response: APIResponse): Promise<string> {
  await expectError(response, 400, 'invalid_request');
  return (await response.json()).message as string;
}
const read = async (who: Human, id: string) => taskOf(await who.context.get(`/api/v1/tasks/${id}`));

/** AI가 책임자인 진행 중 업무. 작업 단계에 있어 다음이 리뷰다. */
async function working(who: Agent, project: SeededProject, title = '둘째 개발 서버 붙이기'): Promise<Task> {
  let task = await taskOf(await post(who, `/projects/${project.publicId}/tasks`, { title, ownerId: who.user.publicId, result: '시험용 작업 결과' }), 201);
  task = await taskOf(await patch(who, task, { status: 'active' }));
  return taskOf(await patch(who, task, { step: 'next' }));
}

const QUESTION = {
  question: '서버 재연결 주기를 며칠로 할까요?',
  background: '연결 정보가 유출되면 계속 악용될 수 있습니다.',
  options: [
    { name: '180일', impact: '1년에 두 번 다시 연결합니다', reversible: true },
    { name: '90일', impact: '1년에 네 번 다시 연결합니다', reversible: true },
    { name: '제한 없음', impact: '유출되면 직접 해제할 때까지 악용됩니다', reversible: false },
  ],
  recommended: 1,
  recommendReason: '관리 부담과 보안의 균형이 맞습니다',
  blocking: true,
};

async function ask(who: Agent, task: { id: string }, over: Partial<typeof QUESTION> & { dueAt?: string } = {}): Promise<string> {
  const response = await post(who, `/tasks/${task.id}/decision-requests`, { ...QUESTION, ...over });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).decisionId as string;
}
async function decisionOf(who: Human, id: string): Promise<Decision & { project: { id: string }; task: { id: string } }> {
  const response = await who.context.get(`/api/v1/decision-requests/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).decision;
}
const answer = (context: APIRequestContext, id: string, version: number, params: Record<string, unknown>) => write(context, `/api/v1/decision-requests/${id}/answer`, params, { expectedVersion: version });
const defer = (context: APIRequestContext, id: string, version: number, deferred = true) =>
  write(context, `/api/v1/decision-requests/${id}/defer`, { deferred }, { expectedVersion: version });
const clarify = (context: APIRequestContext, id: string, version: number, params: Record<string, unknown> = {}) => write(context, `/api/v1/decision-requests/${id}/clarify`, params, { expectedVersion: version });
const count = async (who: Human) => (await (await who.context.get('/api/v1/decisions/count')).json()).count as number;
const inbox = async (who: Human) => (await (await who.context.get('/api/v1/decisions')).json()).decisions.decision as { total: number; items: Array<Record<string, any>> };
const waiting = async (who: Agent) => (await (await who.worker.get('/worker/v1/waiting')).json()).waiting as Record<'asked' | 'decided', { total: number; items: Array<Record<string, any>> }>;

test('AI가 결정을 요청하고 책임지는 사람이 답하면 AI가 답변을 읽고, 이력에 등록과 답변이 남는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);

  // 책임지는 사람의 결정함에만 나오고 개수에 들어간다. 소유자와 팀장에게는 나오지 않는다.
  expect([await count(t.carol), await count(t.lead), await count(t.bob)]).toEqual([1, 0, 0]);
  expect(await inbox(t.carol)).toMatchObject({ total: 1, items: [{ id, question: QUESTION.question, recommended: '180일', blocking: true, by: { id: t.ai.user.publicId, kind: 'agent' }, task: { id: task.id }, project: { id: t.project.publicId } }] });
  expect((await inbox(t.lead)).total).toBe(0);

  const before = await decisionOf(t.carol, id);
  expect(before).toMatchObject({ state: 'open', version: 1, recommended: 1, answer: null, canAnswer: true, answerer: t.carol.user.displayName, task: { id: task.id } });
  // 다른 구성원은 읽을 수 있지만 답할 수 있다고 나오지 않는다.
  expect(await decisionOf(t.lead, id)).toMatchObject({ canAnswer: false, answerer: t.carol.user.displayName });
  expect((await read(t.lead, task.id)).decisionPending).toBe(true);

  const answered = await answer(t.carol.context, id, before.version, { option: 2, comment: ' 만료 전에 알림이 있으면 좋겠습니다 ' });
  expect(answered.status(), await answered.text()).toBe(200);
  expect((await answered.json()).decision).toMatchObject({ state: 'decided', canAnswer: false, answer: { option: 2, text: '90일', comment: '만료 전에 알림이 있으면 좋겠습니다', by: { id: t.carol.user.publicId, kind: 'human' }, byManager: true } });
  expect([await count(t.carol), (await inbox(t.carol)).total]).toEqual([0, 0]);

  // AI의 조회: 기다리는 것에서 빠지고 답변으로 온다. 업무 맥락에도 있다.
  const mine = await waiting(t.ai);
  expect(mine.asked.total).toBe(0);
  expect(mine.decided).toMatchObject({ total: 1, items: [{ id, question: QUESTION.question, answer: { option: 2, text: '90일', comment: '만료 전에 알림이 있으면 좋겠습니다', byManager: true } }] });
  // 한참 뒤에 다시 실행돼도, 업무가 끝나지 않았으면 답변이 그대로 온다.
  await owner.query("alter table mandu.decision_requests disable trigger decision_requests_lock_content; update mandu.decision_requests set closed_at = now() - interval '30 days' where public_id = '" + id + "'; alter table mandu.decision_requests enable trigger decision_requests_lock_content");
  expect((await waiting(t.ai)).decided.total).toBe(1);
  const context = await taskOf(await t.ai.worker.get(`/worker/v1/tasks/${task.id}`));
  expect(context.decisionPending).toBe(false);
  expect(context.decisions).toMatchObject([{ id, state: 'decided', answer: { text: '90일' } }]);

  // 이력: 요청은 AI가 그 서버에서, 답변은 사람이 한 것으로 남는다. 업무의 버전은 오르지 않는다.
  const after = await read(t.carol, task.id);
  expect(after.version).toBe(task.version);
  expect(after.history.slice(0, 2)).toMatchObject([
    { byKind: 'human', by: t.carol.user.displayName, device: null, changes: { decisionAnswered: { from: QUESTION.question, to: '90일' } } },
    { byKind: 'agent', by: t.ai.user.displayName, device: 'dev-host', changes: { decisionRequested: { from: null, to: QUESTION.question } } },
  ]);
  // 답을 받았으므로 리뷰로 넘길 수 있다.
  expect((await taskOf(await patch(t.ai, after, { step: 'next' }))).status).toBe('review');
});

test('직접 입력으로도 결정하고, 선택지와 글을 함께 주거나 둘 다 비우거나 없는 선택지를 고르면 거절한다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task, { options: QUESTION.options.slice(0, 2) });
  expect(await reasonOf(await answer(t.carol.context, id, 1, {}))).toBe('decision.answer_invalid');
  expect(await reasonOf(await answer(t.carol.context, id, 1, { option: 1, text: '둘 다' }))).toBe('decision.answer_invalid');
  expect(await reasonOf(await answer(t.carol.context, id, 1, { option: 3 }))).toBe('decision.answer_invalid');
  expect(await reasonOf(await answer(t.carol.context, id, 1, { text: '   ' }))).toBe('decision.text_required');
  await expectError(await answer(t.carol.context, id, 1, { option: 4 }), 400, 'invalid_request');
  expect((await decisionOf(t.carol, id)).state).toBe('open');
  expect((await answer(t.carol.context, id, 1, { text: '120일' })).status()).toBe(200);
  expect((await decisionOf(t.carol, id)).answer).toMatchObject({ option: null, text: '120일', comment: null });
});

test('답변은 그 AI를 책임지는 사람만 한다. AI 자신, 소유자와 팀장, 다른 AI를 책임지는 구성원, 바깥 사람은 거절된다', async () => {
  const t = await team();
  const dave = await human('다른 AI의 책임자');
  const otherAi = await agent('Codex', dave.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')", [t.project.id, dave.user.id, otherAi.user.id]);
  const outsider = await human('바깥 사람');
  const id = await ask(t.ai, await working(t.ai, t.project));

  for (const who of [t.lead, t.bob, dave, outsider]) {
    await expectError(await answer(who.context, id, 1, { option: 1 }), 403, 'forbidden');
    await expectError(await clarify(who.context, id, 1), 403, 'forbidden');
  }
  // 바깥 사람은 읽지도 못하고, 없는 요청과 같은 답을 받는다.
  const hidden = await outsider.context.get(`/api/v1/decision-requests/${id}`);
  const missing = await outsider.context.get(`/api/v1/decision-requests/${randomUUID()}`);
  expect([hidden.status(), await hidden.text()]).toEqual([missing.status(), await missing.text()]);
  expect(hidden.status()).toBe(403);

  // AI: 워커 주소에는 답변 경로가 없고, 브라우저 세션은 읽기만 되며, 토큰은 /api/v1에서 쓰지 못한다.
  for (const ai of [t.ai, otherAi]) {
    expect((await ai.worker.post(`/worker/v1/decision-requests/${id}/answer`, { data: { update: { operationId: randomUUID(), expectedVersion: 1 }, params: { option: 1 } } })).status()).toBe(403);
    expect(await reasonOf(await answer(ai.browser, id, 1, { option: 1 }))).toBe('session.read_only');
    await expectError(await answer(ai.worker, id, 1, { option: 1 }), 401, 'unauthenticated');
    // DB 함수를 워커의 길로 직접 불러도 거절된다.
    await expect(withScope(appPool, { userId: ai.user.id, access: 'write', channel: 'worker' }, (tx) => tx.query('select mandu.answer_decision($1, 1, 1, null, null)', [id]))).rejects.toMatchObject({ code: 'MD403' });
  }
  // 다른 AI는 남의 요청에 설명을 붙이거나 거두지 못한다.
  await expectError(await post(otherAi, `/decision-requests/${id}/withdraw`, {}), 403, 'forbidden');
  await expectError(await post(otherAi, `/decision-requests/${id}/explain`, { text: '끼어들기' }), 403, 'forbidden');
  // 답한 사람의 칸에 AI를 적는 것은 외래 키가 거절한다.
  await expect(owner.query("update mandu.decision_requests set state = 'decided', answer_option = 1, decided_by = $2, closed_at = now() where public_id = $1", [id, t.ai.user.id])).rejects.toMatchObject({ code: '23503' });

  expect(await decisionOf(t.carol, id)).toMatchObject({ state: 'open', version: 1 });
  expect((await answer(t.carol.context, id, 1, { option: 1 })).status()).toBe(200);
});

test('AI는 자기가 책임자인 진행 중 업무에만 요청하고, 형식이 틀린 요청과 넷째 열린 요청은 거절된다', async () => {
  const t = await team();
  const path = (task: { id: string }) => `/tasks/${task.id}/decision-requests`;
  // 시작 전, 남의 업무, 구성원이 아닌 프로젝트.
  const todo = await taskOf(await post(t.ai, `/projects/${t.project.publicId}/tasks`, { title: '시작 전', ownerId: t.ai.user.publicId }), 201);
  expect(await reasonOf(await post(t.ai, path(todo), QUESTION))).toBe('decision.task_not_active');
  let others = await taskOf(await write(t.carol.context, `/api/v1/projects/${t.project.publicId}/tasks`, { title: '캐럴의 업무', ownerId: t.carol.user.publicId }), 201);
  others = await taskOf(await patchBy(t.carol.context, '/api/v1', others, { status: 'active' }));
  await expectError(await post(t.ai, path(others), QUESTION), 403, 'forbidden');
  await expectError(await post(t.ai, `/tasks/${others.id}/agent-decisions`, { content: '남의 업무', reason: '사유' }), 403, 'forbidden');
  const elsewhere = await addProject(owner, `다른 프로젝트 ${randomUUID().slice(0, 8)}`, t.lead.user.id);
  const foreign = await taskOf(await write(t.lead.context, `/api/v1/projects/${elsewhere.publicId}/tasks`, { title: '바깥 업무' }), 201);
  await expectError(await post(t.ai, path(foreign), QUESTION), 403, 'forbidden');

  const task = await working(t.ai, t.project);
  const [first, second] = QUESTION.options;
  for (const [over, status] of [
    [{ options: [first] }, null],
    [{ options: [...QUESTION.options, { name: '넷째', impact: 'x', reversible: true }] }, null],
    [{ options: [first, { ...second, name: ' 180일 ' }] }, 'decision.options_invalid'],
    [{ options: [first, second], recommended: 3 }, 'decision.options_invalid'],
    [{ question: '   ' }, 'decision.text_required'],
    [{ question: '가'.repeat(301) }, null],
    [{ blocking: 'yes' }, null],
    [{ answerer: t.lead.user.publicId }, null],
  ] as Array<[Record<string, unknown>, string | null]>) {
    const reason = await reasonOf(await post(t.ai, path(task), { ...QUESTION, ...over }));
    if (status !== null) expect(reason, JSON.stringify(over)).toBe(status);
  }
  expect((await read(t.carol, task.id)).decisions).toEqual([]);

  // 같은 요청 번호로 다시 보내면 한 건만 생긴다.
  const operationId = randomUUID();
  const one = await post(t.ai, path(task), { ...QUESTION, blocking: false }, operationId);
  const again = await post(t.ai, path(task), { ...QUESTION, blocking: false }, operationId);
  expect((await again.json()).decisionId).toBe((await one.json()).decisionId);
  await ask(t.ai, task, { question: '둘째 질문', blocking: false });
  await ask(t.ai, task, { question: '셋째 질문', blocking: true });
  expect(await reasonOf(await post(t.ai, path(task), QUESTION))).toBe('decision.too_many');
  // 작업이 멈춘 요청이 먼저 나온다.
  expect((await inbox(t.carol)).items.map((item) => item.question)).toEqual(['셋째 질문', QUESTION.question, '둘째 질문']);
  // 하나를 거두면 자리가 난다. 거둔 것은 답할 수 없다.
  const withdrawn = (await one.json()).decisionId as string;
  await taskOf(await post(t.ai, `/decision-requests/${withdrawn}/withdraw`, {}));
  expect(await reasonOf(await answer(t.carol.context, withdrawn, 2, { option: 1 }))).toBe('decision.closed');
  expect(await reasonOf(await post(t.ai, `/decision-requests/${withdrawn}/withdraw`, {}))).toBe('decision.closed');
  expect((await read(t.carol, task.id)).history[0]!.changes).toMatchObject({ decisionWithdrawn: { to: QUESTION.question } });
  await ask(t.ai, task, { question: '넷째 질문', blocking: false });
  expect(await count(t.carol)).toBe(3);
});

test('책임지는 사람이 그 프로젝트의 활성 구성원이 아니면 요청을 거절하고, 요청한 뒤 떠나면 읽지도 답하지도 못한다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  await removeMember(owner, t.project.id, t.carol.user.id);
  expect(await reasonOf(await post(t.ai, `/tasks/${task.id}/decision-requests`, QUESTION))).toBe('decision.no_answerer');
  expect([await count(t.carol), (await inbox(t.carol)).total]).toEqual([0, 0]);
  await expectError(await t.carol.context.get(`/api/v1/decision-requests/${id}`), 403, 'forbidden');
  await expectError(await answer(t.carol.context, id, 1, { option: 1 }), 403, 'forbidden');
  expect(await decisionOf(t.lead, id)).toMatchObject({ answerer: null, canAnswer: false });
  // 답할 사람이 없어진 요청으로 업무가 영영 막히지 않는다. 팀장이 책임자를 바꾸면 요청이 닫힌다.
  expect(await reasonOf(await patch(t.ai, task, { step: 'next' }))).toBe('task.decision_pending');
  const moved = await taskOf(await patchBy(t.bob.context, '/api/v1', task, { ownerId: t.bob.user.publicId }));
  expect(moved).toMatchObject({ decisionPending: false, decisions: [{ id, state: 'closed' }] });
  expect((await taskOf(await patchBy(t.bob.context, '/api/v1', moved, { step: 'next' }))).status).toBe('review');
});

test('한 요청에는 한 번만 답하고, 동시에 온 두 답 가운데 하나만 남으며, 같은 요청 번호는 저장한 결과를 돌려준다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  const both = await Promise.all([answer(t.carol.context, id, 1, { option: 1 }), answer(t.carol.context, id, 1, { option: 2 })]);
  expect(both.map((response) => response.status()).sort()).toEqual([200, 400]);
  const winner = (await both.find((response) => response.status() === 200)!.json()).decision as Decision;
  expect(await reasonOf(both.find((response) => response.status() === 400)!)).toBe('decision.closed');
  expect(await reasonOf(await answer(t.carol.context, id, winner.version, { option: 3 }))).toBe('decision.closed');
  expect((await decisionOf(t.carol, id)).answer!.option).toBe(winner.answer!.option);
  // 결정한 요청은 거두지도 설명을 붙이지도 못한다. 내용은 테이블 소유자의 연결로도 바뀌지 않는다.
  expect(await reasonOf(await post(t.ai, `/decision-requests/${id}/withdraw`, {}))).toBe('decision.closed');
  expect(await reasonOf(await post(t.ai, `/decision-requests/${id}/explain`, { text: '뒤늦은 설명' }))).toBe('decision.closed');
  await expect(owner.query("update mandu.decision_requests set question = '바꾼 질문' where public_id = $1", [id])).rejects.toMatchObject({ code: 'MD400' });

  const other = await ask(t.ai, task, { question: '다시 보내기' });
  const operation = { operationId: randomUUID(), expectedVersion: 1 };
  const send = (params: object) => t.carol.context.post(`/api/v1/decision-requests/${other}/answer`, { headers: { origin: apiUrl }, data: { update: operation, params } });
  const [sent, resent] = [await send({ option: 1 }), await send({ option: 1 })];
  expect([sent.status(), await resent.text()]).toEqual([200, await sent.text()]);
  await expectError(await send({ option: 2 }), 409, 'operation_conflict');
});

test('추가 설명을 요청하면 개수에서 빠지고, AI가 설명을 덧붙이면 다시 들어오며, 설명을 보지 못한 답은 거절된다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  // 설명을 요청받지 않았으면 덧붙일 수 없다.
  expect(await reasonOf(await post(t.ai, `/decision-requests/${id}/explain`, { text: '먼저 붙이기' }))).toBe('decision.not_asked');

  expect((await clarify(t.carol.context, id, 1, { text: '90일이면 몇 대를 다시 연결하나요?' })).status()).toBe(200);
  expect([await count(t.carol), (await inbox(t.carol)).total]).toEqual([0, 0]);
  expect(await reasonOf(await clarify(t.carol.context, id, 2))).toBe('decision.already_asked');
  expect((await waiting(t.ai)).asked).toMatchObject({ total: 1, items: [{ id, state: 'clarify', ask: '90일이면 몇 대를 다시 연결하나요?', blocking: true }] });
  // 답을 기다리는 동안에도 작업은 멈춰 있다.
  expect(await reasonOf(await patch(t.ai, task, { step: 'next' }))).toBe('task.decision_pending');

  await taskOf(await post(t.ai, `/decision-requests/${id}/explain`, { text: '두 대입니다.' }));
  expect([await count(t.carol), (await waiting(t.ai)).asked.items[0]!.state]).toEqual([1, 'open']);
  // 설명이 붙기 전에 읽은 버전으로는 답하지 못한다.
  await expectError(await answer(t.carol.context, id, 2, { option: 1 }), 409, 'version_conflict');
  const current = await decisionOf(t.carol, id);
  expect(current.notes).toMatchObject([
    { kind: 'ask', body: '90일이면 몇 대를 다시 연결하나요?', by: { id: t.carol.user.publicId } },
    { kind: 'explain', body: '두 대입니다.', by: { id: t.ai.user.publicId } },
  ]);
  // 한 번 더 오가고, 글 없이 요청할 수도 있다. 설명을 기다리는 중에도 사람은 결정할 수 있다.
  expect((await clarify(t.carol.context, id, current.version)).status()).toBe(200);
  const asking = await decisionOf(t.carol, id);
  expect(asking).toMatchObject({ state: 'clarify', canAnswer: true });
  expect((await answer(t.carol.context, id, asking.version, { option: 2 })).status()).toBe(200);
  expect((await read(t.lead, task.id)).history.slice(0, 5).map((item) => Object.keys(item.changes)[0])).toEqual(['decisionAnswered', 'decisionClarify', 'decisionExplained', 'decisionClarify', 'decisionRequested']);
});

test('작업이 멈춘 열린 요청이 있으면 AI도 사람도 리뷰로 넘기거나 완료할 수 없고, 멈추지 않은 요청은 막지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  expect(await reasonOf(await patch(t.ai, task, { step: 'next' }))).toBe('task.decision_pending');
  expect(await reasonOf(await patchBy(t.lead.context, '/api/v1', task, { step: 'next' }))).toBe('task.decision_pending');
  // 테이블을 직접 고쳐도 트리거가 막는다.
  await expect(owner.query("update mandu.tasks set status = 'done', closed_at = now() where public_id = $1", [task.id])).rejects.toMatchObject({ message: 'task.decision_pending' });
  // 내용 고치기와 작업 결과 적기는 막지 않는다.
  const edited = await taskOf(await patch(t.ai, task, { result: '결과를 더 적음' }));
  expect((await answer(t.carol.context, id, 1, { option: 1 })).status()).toBe(200);

  const free = await ask(t.ai, task, { question: '멈추지 않은 질문', blocking: false });
  const review = await taskOf(await patch(t.ai, edited, { step: 'next' }));
  expect([review.status, review.decisionPending]).toEqual(['review', false]);
  expect(await count(t.carol)).toBe(2);
  // 리뷰를 통과해 완료되면 남은 요청은 닫히고 개수에서 빠진다.
  expect((await taskOf(await patchBy(t.lead.context, '/api/v1', review, { step: 'next' }))).status).toBe('done');
  expect(await count(t.carol)).toBe(0);
  expect((await decisionOf(t.carol, free)).state).toBe('closed');

  // 첫 단계에서 작업 단계로 가는 이동은 막지 않는다.
  let early = await taskOf(await post(t.ai, `/projects/${t.project.publicId}/tasks`, { title: '첫 단계', ownerId: t.ai.user.publicId }), 201);
  early = await taskOf(await patch(t.ai, early, { status: 'active' }));
  await ask(t.ai, early);
  expect((await taskOf(await patch(t.ai, early, { step: 'next' }))).stepPosition).toBe(2);
});

test('업무를 취소하거나 삭제하면 열린 요청이 개수에 남지 않고, 보관한 프로젝트의 요청에는 답하지 못한다', async () => {
  const t = await team();
  const [first, second, third] = [await working(t.ai, t.project, '취소할 업무'), await working(t.ai, t.project, '삭제할 업무'), await working(t.ai, t.project, '남는 업무')];
  const [canceled, deleted, kept] = [await ask(t.ai, first), await ask(t.ai, second), await ask(t.ai, third)];
  expect(await count(t.carol)).toBe(3);
  const after = await taskOf(await write(t.lead.context, `/api/v1/tasks/${first.id}/cancel`, { reason: '하지 않기로 함' }, { expectedVersion: first.version }));
  expect(after.decisions).toMatchObject([{ id: canceled, state: 'closed', canAnswer: false }]);
  expect(after.history.some((item) => 'decisionClosed' in item.changes)).toBe(true);
  expect(await reasonOf(await defer(t.carol.context, canceled, 2))).toBe('decision.closed');
  expect(await decisionOf(t.carol, canceled)).toMatchObject({ state: 'closed', deferred: false });
  expect(await reasonOf(await answer(t.carol.context, canceled, 2, { option: 1 }))).toBe('decision.closed');
  expect((await write(t.lead.context, `/api/v1/tasks/${second.id}/delete`, {}, { expectedVersion: second.version })).status()).toBe(200);
  await expectError(await answer(t.carol.context, deleted, 1, { option: 1 }), 403, 'forbidden');
  expect([await count(t.carol), (await waiting(t.ai)).asked.total]).toEqual([1, 1]);

  const { version } = await projectDetail(t.lead.context, t.project.publicId);
  expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/archive`, {}, { expectedVersion: version })).status()).toBe(200);
  expect(await count(t.carol)).toBe(0);
  expect((await decisionOf(t.carol, kept)).canAnswer).toBe(false);
  await expectError(await defer(t.carol.context, kept, 1), 403, 'forbidden');
  expect(await decisionOf(t.carol, kept)).toMatchObject({ version: 1, deferred: false });
  await expectError(await answer(t.carol.context, kept, 1, { option: 1 }), 403, 'forbidden');
});

test('AI를 책임지는 사람이 바뀌면 열린 요청은 새 책임자에게 가고 전 책임자는 답하지 못한다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const done = await ask(t.ai, task, { question: '먼저 답한 질문' });
  expect((await answer(t.carol.context, done, 1, { option: 1 })).status()).toBe(200);
  const id = await ask(t.ai, task);
  await setAgentManager(migratorDb, t.ai.user.publicId, t.bob.user.publicId);
  expect([await count(t.carol), await count(t.bob)]).toEqual([0, 1]);
  await expectError(await answer(t.carol.context, id, 1, { option: 1 }), 403, 'forbidden');
  expect(await decisionOf(t.bob, id)).toMatchObject({ canAnswer: true, answerer: t.bob.user.displayName });
  expect((await answer(t.bob.context, id, 1, { option: 2 })).status()).toBe(200);
  // 전 책임자의 답변은 지금 책임지는 사람의 것이 아니라고 표시된다.
  expect((await decisionOf(t.bob, done)).answer).toMatchObject({ byManager: false, by: { id: t.carol.user.publicId } });
});

test('다른 AI가 이어받은 업무에서 앞 AI의 요청에 온 답변은 이어받은 AI의 요청이 아닌 것으로 읽힌다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  expect((await answer(t.carol.context, id, 1, { option: 1 })).status()).toBe(200);
  const codex = await agent('Codex', t.bob.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, codex.user.id]);
  await taskOf(await patchBy(t.lead.context, '/api/v1', task, { ownerId: codex.user.publicId }));
  const seen = await taskOf(await codex.worker.get(`/worker/v1/tasks/${task.id}`));
  expect(seen.decisions).toMatchObject([{ id, requestedBy: { id: t.ai.user.publicId }, answer: { by: { id: t.carol.user.publicId } } }]);
  expect((await waiting(codex)).decided.total).toBe(0);
});

test('자동으로 닫힌 요청은 리뷰한 AI의 작업으로 세지 않고, 작업한 AI는 여전히 스스로 통과시킬 수 없다', async () => {
  const t = await team();
  const codex = await agent('Codex', t.bob.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, codex.user.id]);
  let task = await working(t.ai, t.project);
  await ask(t.ai, task, { blocking: false });
  task = await taskOf(await patch(t.ai, task, { step: 'next' }));
  // 리뷰만 한 AI가 통과시켜 완료되면 열린 요청이 닫힌다. 다시 연 업무의 리뷰도 그 AI가 할 수 있다.
  task = await taskOf(await patch(codex, task, { step: 'next' }));
  expect([task.status, task.decisions[0]!.state]).toEqual(['done', 'closed']);
  task = await taskOf(await write(t.lead.context, `/api/v1/tasks/${task.id}/reopen`, { reason: '다시 확인' }, { expectedVersion: task.version }));
  task = await taskOf(await patch(t.ai, task, { status: 'active' }));
  for (let step = 0; step < 2; step += 1) task = await taskOf(await patch(t.ai, task, { step: 'next' }));
  expect((await taskOf(await patch(codex, task, { step: 'next' }))).status).toBe('done');

  // 책임자였던 AI는 결정만 요청했어도 작업한 것이다. 책임자에서 빠진 뒤에도 통과시키지 못한다.
  let mine = await taskOf(await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/tasks`, { title: '사람이 만든 업무', ownerId: codex.user.publicId, result: '결과' }), 201);
  mine = await taskOf(await patchBy(t.lead.context, '/api/v1', mine, { status: 'active' }));
  await ask(codex, mine);
  mine = await taskOf(await patchBy(t.lead.context, '/api/v1', mine, { ownerId: t.lead.user.publicId }));
  for (let step = 0; step < 2; step += 1) mine = await taskOf(await patchBy(t.lead.context, '/api/v1', mine, { step: 'next' }));
  expect(await reasonOf(await patch(codex, mine, { step: 'next' }))).toBe('task.gate_by_other');
});

test('AI가 책임자를 비워 닫은 자기 요청은 거둔 것으로 남고, 사람이 바꾸면 종료로 남는다', async () => {
  const t = await team();
  const started = async () => taskOf(await patch(t.ai, await taskOf(await post(t.ai, `/projects/${t.project.publicId}/tasks`, { title: '첫 단계', ownerId: t.ai.user.publicId }), 201), { status: 'active' }));
  let task = await started();
  await ask(t.ai, task);
  task = await taskOf(await patch(t.ai, task, { status: 'todo' }));
  task = await taskOf(await patch(t.ai, task, { ownerId: null }));
  expect(task.decisions).toMatchObject([{ state: 'withdrawn' }]);
  expect(task.history.find((item) => 'decisionWithdrawn' in item.changes)).toMatchObject({ byKind: 'agent', changes: { decisionWithdrawn: { to: QUESTION.question } } });
  let other = await started();
  await ask(t.ai, other);
  other = await taskOf(await patchBy(t.lead.context, '/api/v1', other, { ownerId: t.lead.user.publicId }));
  expect(other.decisions).toMatchObject([{ state: 'closed' }]);
});

test('리뷰 중 열에 있어도 작업 단계(문서화)이면 요청할 수 있고 판단 단계에서는 거절되며, 보이지 않는 문자만 다른 선택지는 같은 이름으로 본다', async () => {
  const t = await team();
  let task = await taskOf(await post(t.ai, `/projects/${t.project.publicId}/tasks`, { title: '리뷰 필수', ownerId: t.ai.user.publicId, reviewRequired: true, result: '결과' }), 201);
  task = await taskOf(await patch(t.ai, task, { status: 'active' }));
  for (let step = 0; step < 3; step += 1) task = await taskOf(await patch(t.ai, task, { step: 'next' }));
  const path = `/tasks/${task.id}/decision-requests`;
  expect(await reasonOf(await post(t.ai, path, QUESTION))).toBe('decision.task_not_active');
  task = await taskOf(await patchBy(t.lead.context, '/api/v1', task, { step: 'next' }));
  expect([task.status, task.stepPosition]).toEqual(['review', 5]);
  const [first, second] = QUESTION.options;
  for (const name of ['180\u200b일', '180일\ufeff', '180\u2060일', '180일'.normalize('NFD')]) {
    expect(await reasonOf(await post(t.ai, path, { ...QUESTION, options: [first, { ...second, name }] })), JSON.stringify(name)).toBe('decision.options_invalid');
  }
  // 보이지 않는 문자는 저장하기 전에 빠지므로, 그것만 있는 이름은 빈 글이다.
  expect(await reasonOf(await post(t.ai, path, { ...QUESTION, options: [first, { ...second, name: '\u200b\u200b' }] }))).toBe('decision.text_required');
  const id = await ask(t.ai, task);
  expect(await reasonOf(await patch(t.ai, task, { step: 'next' }))).toBe('task.decision_pending');
  expect((await answer(t.carol.context, id, 1, { option: 1 })).status()).toBe(200);
  expect((await taskOf(await patch(t.ai, task, { step: 'next' }))).stepPosition).toBe(6);
});

test('업무 상세는 결정 요청을 30건까지 싣고 전체 건수를 따로 알리며, AI가 기다리는 것의 답변도 정한 건수만 싣는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  await owner.query(
    `insert into mandu.decision_requests (task_id, requested_by, question, background, options, recommended, recommend_reason, blocking, state, answer_option, decided_by, closed_at)
     select k.id, $2, '질문 ' || n, '배경', $3::jsonb, 1, '사유', false, 'decided', 1, $4, now() - make_interval(mins => n) from generate_series(1, 35) n join mandu.tasks k on k.public_id = $1`,
    [task.id, t.ai.user.id, JSON.stringify(QUESTION.options), t.carol.user.id],
  );
  const seen = (await read(t.carol, task.id)) as Task & { decisionTotal: number };
  expect([seen.decisions.length, seen.decisionTotal]).toEqual([30, 35]);
  const mine = (await (await t.ai.worker.get('/worker/v1/waiting?limit=2')).json()).waiting.decided as { total: number; items: Array<{ question: string }> };
  expect([mine.total, mine.items.map((item) => item.question)]).toEqual([35, ['질문 1', '질문 2']]);
});

test('AI가 스스로 정한 사항은 업무에 남고 누구의 처리할 것에도 들어가지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const response = await post(t.ai, `/tasks/${task.id}/agent-decisions`, { content: '등록 코드의 유효 시간은 10분으로 정했습니다', reason: '입력에 충분하고 유출 위험이 작음' });
  expect(response.status(), await response.text()).toBe(201);
  const seen = await read(t.carol, task.id);
  expect(seen.agentDecisions).toMatchObject([{ content: '등록 코드의 유효 시간은 10분으로 정했습니다', reason: '입력에 충분하고 유출 위험이 작음', by: { id: t.ai.user.publicId, kind: 'agent' } }]);
  expect(seen.decisions).toEqual([]);
  expect([await count(t.carol), seen.decisionPending]).toEqual([0, false]);
  expect(seen.history[0]).toMatchObject({ byKind: 'agent', changes: { agentDecision: { to: '등록 코드의 유효 시간은 10분으로 정했습니다' } } });
  expect(await reasonOf(await post(t.ai, `/tasks/${task.id}/agent-decisions`, { content: ' ', reason: '사유' }))).toBe('decision.text_required');
  // 사람은 AI가 정한 사항을 대신 적지 못한다.
  await expect(withScope(appPool, { userId: t.lead.user.id, access: 'write' }, (tx) => tx.query("select mandu.record_agent_decision($1, '내용', '사유')", [task.id]))).rejects.toMatchObject({ code: 'MD403' });
});

test('결정 요청의 재전송, 읽음, 추가 설명과 답변자 변경을 알림에 반영한다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const operation = randomUUID();
  const send = () => post(t.ai, `/tasks/${task.id}/decision-requests`, QUESTION, operation);
  const id = (await (await send()).json()).decisionId;
  expect((await (await send()).json()).decisionId).toBe(id);
  const mine = await notices(t.carol);
  expect(mine).toMatchObject([{ kind: 'decision', decisionId: id, title: QUESTION.question }]);
  expect(await notices(t.lead)).toEqual([]);
  await expectError(await t.ai.browser.get('/api/v1/notifications'), 403, 'forbidden');
  expect((await markRead(t.carol, mine[0]!.id)).status()).toBe(200);
  expect(await notices(t.carol)).toEqual([]);
  expect(await decisionOf(t.carol, id)).toMatchObject({ state: 'open', version: 1 });
  expect(await count(t.carol)).toBe(1);
  expect((await clarify(t.carol.context, id, 1)).status()).toBe(200);
  expect(await notices(t.carol)).toEqual([]);
  await taskOf(await post(t.ai, `/decision-requests/${id}/explain`, { text: '두 대입니다' }));
  const again = await notices(t.carol);
  expect(again).toHaveLength(1);
  expect(again[0]!.id).not.toBe(mine[0]!.id);
  await setAgentManager(migratorDb, t.ai.user.publicId, t.bob.user.publicId);
  expect(await notices(t.carol)).toEqual([]);
  await expectError(await markRead(t.carol, again[0]!.id), 403, 'forbidden');
  expect(await notices(t.bob)).toMatchObject([{ decisionId: id }]);
  expect((await answer(t.bob.context, id, 3, { option: 1 })).status()).toBe(200);
  expect(await notices(t.bob)).toEqual([]);
});

test('답변을 위해 업무를 잠근 동안에도 담당자 변경은 업무 잠금을 기다리지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const id = await ask(t.ai, task);
  const first = (await notices(t.carol))[0]!;
  expect((await markRead(t.carol, first.id)).status()).toBe(200);
  const review = await working(t.ai, t.project, '먼저 온 리뷰');
  await taskOf(await patch(t.ai, review, { step: 'next' }));
  const client = await owner.connect();
  try {
    await client.query('begin');
    await client.query('select 1 from mandu.tasks where public_id = $1 for update', [task.id]);
    await setAgentManager({ ...migratorDb, lock_timeout: 1500 }, t.ai.user.publicId, t.bob.user.publicId);
  } finally {
    await client.query('rollback');
    client.release();
  }
  const next = await notices(t.bob);
  expect(next).toMatchObject([{ decisionId: id }, { taskId: review.id }]);
  expect(next[0]!.id).not.toBe(first.id);
  await expectError(await markRead(t.carol, first.id), 403, 'forbidden');
  await expectError(await answer(t.carol.context, id, 1, { option: 1 }), 403, 'forbidden');
  expect((await decisionOf(t.bob, id)).state).toBe('open');
});

test('기한순으로 정렬하고, 기한을 넘겨 미룬 요청도 답변 전으로 남으며 답변은 업무 보류를 풀지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const none = await ask(t.ai, task, { question: '기한 없음', blocking: false });
  const later = await ask(t.ai, task, { question: '나중 기한', blocking: false, dueAt: new Date(Date.now() + 90 * 86_400_000).toISOString() });
  const operationId = randomUUID();
  const due = Date.now() + 3000;
  const dueAt = new Date(due + 9 * 3_600_000).toISOString().replace('Z', '+09:00');
  const submit = () => post(t.ai, `/tasks/${task.id}/decision-requests`, { ...QUESTION, dueAt }, operationId);
  const first = await submit();
  expect(first.status()).toBe(201);
  const id = (await first.json()).decisionId as string;
  await expect.poll(() => Date.now()).toBeGreaterThan(due);
  // 기한이 지나도 같은 쓰기 번호는 새 요청이 아니다.
  expect((await (await submit()).json()).decisionId).toBe(id);
  const list = await inbox(t.carol);
  expect(list.items.map((item) => item.id)).toEqual([id, later, none]);
  expect(Date.parse(list.items[0]!.dueAt)).toBe(due);
  expect(list.items[2]!.dueAt).toBeNull();
  await expect(owner.query('update mandu.decision_requests set due_at = now() where public_id = $1', [id])).rejects.toMatchObject({ message: 'decision.closed' });
  expect((await defer(t.carol.context, id, 1)).status()).toBe(200);
  await expectError(await answer(t.carol.context, id, 1, { option: 1 }), 409, 'version_conflict');
  expect(await decisionOf(t.carol, id)).toMatchObject({ version: 2, deferred: true, state: 'open', answer: null });
  expect(await decisionOf(t.lead, id)).toMatchObject({ deferred: false });
  expect(await count(t.carol)).toBe(3);
  expect((await inbox(t.carol)).total).toBe(2);
  const dashboard = await t.carol.context.get(`/api/v1/projects/${t.project.publicId}/dashboard`);
  expect((await dashboard.json()).dashboard.inbox.items[0]).toMatchObject({ id, dueAt: list.items[0]!.dueAt });
  expect((await waiting(t.ai)).asked.items).toContainEqual(expect.objectContaining({ id, state: 'open', dueAt: list.items[0]!.dueAt }));
  expect((await waiting(t.ai)).decided.total).toBe(0);
  expect(await read(t.carol, task.id)).toMatchObject({ decisionPending: true, version: task.version, stepPosition: task.stepPosition });
  expect(await reasonOf(await patch(t.ai, task, { step: 'next' }))).toBe('task.decision_pending');
  const held = await taskOf(await write(t.lead.context, `/api/v1/tasks/${task.id}/hold`, { reason: '일정 변경' }, { expectedVersion: task.version }));
  expect((await answer(t.carol.context, id, 2, { option: 1 })).status()).toBe(200);
  expect(await read(t.carol, task.id)).toMatchObject({ onHold: true, decisionPending: false, version: held.version, stepPosition: held.stepPosition });
  expect(await reasonOf(await patch(t.ai, held, { step: 'next' }))).toBe('task.on_hold');
});

test('현재 책임자만 미룰 수 있고 설명이 오거나 책임자가 바뀌면 일반 요청으로 보인다', async () => {
  const t = await team();
  const id = await ask(t.ai, await working(t.ai, t.project));
  for (const who of [t.lead, t.bob, await human('외부인')]) await expectError(await defer(who.context, id, 1), 403, 'forbidden');
  await expectError(await write(t.carol.context, `/api/v1/decision-requests/${id}/defer?extra=1`, { deferred: true }, { expectedVersion: 1 }), 400, 'invalid_request');
  await expectError(await defer(await open({}), id, 1), 401, 'unauthenticated');
  expect(await reasonOf(await defer(t.ai.browser, id, 1))).toBe('session.read_only');
  expect(await decisionOf(t.carol, id)).toMatchObject({ version: 1, deferred: false });
  expect((await defer(t.carol.context, id, 1)).status()).toBe(200);
  await expectError(await defer(t.carol.context, id, 1, false), 409, 'version_conflict');
  expect((await clarify(t.carol.context, id, 2)).status()).toBe(200);
  expect(await reasonOf(await defer(t.carol.context, id, 3))).toBe('decision.already_asked');
  expect((await post(t.ai, `/decision-requests/${id}/explain`, { text: '두 대입니다' })).status()).toBe(200);
  expect(await inbox(t.carol)).toMatchObject({ total: 1, items: [{ id }] });
  expect((await defer(t.carol.context, id, 4)).status()).toBe(200);
  await setAgentManager(migratorDb, t.ai.user.publicId, t.bob.user.publicId);
  await expectError(await defer(t.carol.context, id, 5, false), 403, 'forbidden');
  expect(await decisionOf(t.bob, id)).toMatchObject({ deferred: false, version: 5 });
  expect(await inbox(t.bob)).toMatchObject({ total: 1, items: [{ id }] });
});

test('이미 지났거나 90일을 넘긴 기한은 API와 DB에서 거절하며 요청을 남기지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  for (const delta of [-86_400_000, 0, 91 * 86_400_000]) {
    const params = { ...QUESTION, dueAt: new Date(Date.now() + delta).toISOString() };
    expect(await reasonOf(await post(t.ai, `/tasks/${task.id}/decision-requests`, params))).toBe('decision.due_invalid');
    await expect(withScope(appPool, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, (tx) =>
      tx.query('select mandu.request_decision($1, $2)', [task.id, params]),
    )).rejects.toMatchObject({ code: 'MD400', message: 'decision.due_invalid' });
  }
  expect(await count(t.carol)).toBe(0);
});

test('시차가 없거나 날짜가 잘못된 답변 기한으로는 결정 요청을 만들지 않는다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  for (const dueAt of ['2027-01-01', '2027-01-01T12:00:00', '2027-02-30T12:00:00Z', '0001-01-01T00:00:00+09:00', '9999-12-31T23:59:59-04:00', 'infinity', null]) {
    await expectError(await post(t.ai, `/tasks/${task.id}/decision-requests`, { ...QUESTION, dueAt }), 400, 'invalid_request');
  }
  expect(await count(t.carol)).toBe(0);
});

test('기한을 도입하기 전에 저장한 결정 요청과 답변을 같은 번호로 다시 받을 수 있다', async () => {
  const t = await team();
  const task = await working(t.ai, t.project);
  const operationId = randomUUID();
  const submit = () => post(t.ai, `/tasks/${task.id}/decision-requests`, QUESTION, operationId);
  const id = (await (await submit()).json()).decisionId as string;
  const update = { operationId: randomUUID(), expectedVersion: 1 };
  const decide = () => write(t.carol.context, `/api/v1/decision-requests/${id}/answer`, { option: 1 }, update);
  expect((await decide()).status()).toBe(200);
  await owner.query(
    `update mandu.operations set result = result #- '{body,task,decisions,0,dueAt}' #- '{body,task,decisions,0,deferred}'
      where user_id = $1 and operation_id = $2`, [t.ai.user.id, operationId]);
  await owner.query(
    `update mandu.operations set result = result #- '{body,decision,dueAt}' #- '{body,decision,deferred}' #- '{body,decision,now}'
      where user_id = $1 and operation_id = $2`, [t.carol.user.id, update.operationId]);
  const [asked, answered] = await Promise.all([submit(), decide()]);
  expect([asked.status(), answered.status()]).toEqual([201, 200]);
  expect((await asked.json()).task.decisions).toMatchObject([{ id, state: 'open' }]);
  expect((await answered.json()).decision).toMatchObject({ id, state: 'decided', answer: { option: 1 } });
});
