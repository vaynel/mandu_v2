import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request, test } from '@playwright/test';
import { createPool, type Pool, setAgentManager, withScope } from '@mandu/db';
import { apiServerEnv, apiUrl, appDb, migratorDb } from './env.js';
import { addProject, addSignedInAgent, addSignedInUser, bearer, removeMember, type SeededProject, type SeededUser, SESSION_COOKIE } from './fixtures.js';
import { expectError, projectDetail, write } from './http.js';
import { stripHidden } from '../../apps/web/src/lib/visible.js';

/* 프로젝트 문서(작업 규칙, 결정 기록, 참고 문서)와 공통 규칙, AI의 변경 요청.
   - 소유자와 팀장이 등록하고 고치고 폐지한다. 팀원과 AI는 하지 못한다. 공통 규칙은 본인만 읽고 바꾼다.
   - 규칙은 AI의 업무 맥락에 전체 내용이 실린다. 폐지하거나 승인되지 않은 것은 실리지 않는다.
   - AI는 참고 문서만 직접 쓰고, 나머지는 요청한다. 요청한 뒤 원문이 바뀌면 승인되지 않는다.
   다른 시험과 계정을 함께 쓰지 않는다. */

const secret = apiServerEnv.MANDU_SESSION_SECRET!;
let owner: Pool;
let appPool: Pool;
const contexts: APIRequestContext[] = [];

test.beforeAll(() => {
  owner = createPool({ ...migratorDb, max: 2 });
  appPool = createPool({ ...appDb, max: 4 });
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
  worker: APIRequestContext;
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
  const project = await addProject(owner, `문서 ${randomUUID().slice(0, 8)}`, lead.user.id, { [bob.user.id]: 'admin', [carol.user.id]: 'member', [ai.user.id]: 'member' });
  return { project, lead, bob, carol, ai };
}

interface Doc {
  id: string;
  kind: string;
  title: string;
  body: string;
  version: number;
  retired: boolean;
  approvedBy: { id: string } | null;
  writtenBy: { id: string; kind: string };
  openRequests: number;
  canManage: boolean;
  versions: Array<{ version: number; change: string; restoredFrom: number | null; reason: string; approvedBy: { id: string } | null; requestedBy: { id: string } | null; device: string | null }>;
}
interface Item {
  id: string;
  title: string;
  body: string;
  approvedBy: { id: string; kind: string };
  approvedByManager: boolean;
}
interface Guidance {
  rules: Item[];
  common: Item[];
  decisions: { total: number; items: Item[] };
  references: { total: number; items: Array<{ id: string; title: string; byAgent: boolean }> };
}

async function body<T>(response: APIResponse, key: string, status = 200): Promise<T> {
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json())[key] as T;
}
async function reasonOf(response: APIResponse): Promise<string> {
  await expectError(response, 400, 'invalid_request');
  return (await response.json()).message as string;
}
const post = (who: Agent, path: string, params: unknown, expectedVersion = 0, operationId: string = randomUUID()) => who.worker.post(`/worker/v1${path}`, { data: { update: { operationId, expectedVersion }, params } });
const patchAs = (context: APIRequestContext, path: string, params: unknown, expectedVersion: number) =>
  context.patch(path, { headers: path.startsWith('/api/') ? { origin: apiUrl } : {}, data: { update: { operationId: randomUUID(), expectedVersion }, params } });

const add = (who: Human, project: SeededProject, kind: string, title: string, text = '내용') => write(who.context, `/api/v1/projects/${project.publicId}/documents`, { kind, title, body: text });
const added = async (who: Human, project: SeededProject, kind: string, title: string, text = '내용') => body<Doc>(await add(who, project, kind, title, text), 'document', 201);
const addCommon = (who: Human, title: string, text = '내용') => write(who.context, '/api/v1/common-rules', { title, body: text });
const read = async (who: Human, id: string) => body<Doc>(await who.context.get(`/api/v1/documents/${id}`), 'document');
const act = (who: Human, doc: { id: string; version: number }, verb: string, params: Record<string, unknown> = {}) => write(who.context, `/api/v1/documents/${doc.id}/${verb}`, params, { expectedVersion: doc.version });
const edit = (who: Human, doc: { id: string; version: number }, title: string, text: string) => patchAs(who.context, `/api/v1/documents/${doc.id}`, { title, body: text }, doc.version);
const list = async (who: Human, project: SeededProject) => body<Record<'rule' | 'decision' | 'reference' | 'retired', { total: number; items: Doc[] }> & { canManage: boolean; requests: Array<{ id: string }> }>(await who.context.get(`/api/v1/projects/${project.publicId}/documents`), 'documents');
const count = async (who: Human) => (await (await who.context.get('/api/v1/decisions/count')).json()).count as number;
const inbox = async (who: Human) => (await body<{ document: { total: number; items: Array<Record<string, any>> } }>(await who.context.get('/api/v1/decisions'), 'decisions')).document;
const decide = (who: Human, id: string, verb: 'approve' | 'reject', note?: string) => write(who.context, `/api/v1/document-requests/${id}/${verb}`, note === undefined ? {} : { note });
const waiting = async (who: Agent) => body<Record<'documentAsked' | 'documentAnswered', { total: number; items: Array<Record<string, any>> }>>(await who.worker.get('/worker/v1/waiting'), 'waiting');
const requested = async (response: APIResponse) => body<string>(response, 'requestId', 201);
const askNew = (who: Agent, project: SeededProject, kind = 'rule', title = '새 규칙', text = '새 내용') => post(who, `/projects/${project.publicId}/document-requests`, { kind, title, body: text, reason: '같은 실수가 반복돼서' });
const askEdit = (who: Agent, doc: { id: string; version: number }, text: string) => post(who, `/documents/${doc.id}/requests`, { action: 'edit', body: text, reason: '번호로는 알기 어려워서' }, doc.version);

/** AI가 업무 맥락을 읽을 때 함께 받는 것. */
async function guidance(who: Agent, project: SeededProject): Promise<Guidance> {
  const task = await body<{ id: string }>(await post(who, `/projects/${project.publicId}/tasks`, { title: '맥락을 읽을 업무' }), 'task', 201);
  return body<Guidance>(await who.worker.get(`/worker/v1/tasks/${task.id}`), 'guidance');
}

test('소유자와 팀장이 등록한 작업 규칙과 결정 기록은 AI의 업무 맥락에 전체 내용이 실리고, 참고 문서는 제목만 실린다', async () => {
  const t = await team();
  const rule = await added(t.lead, t.project, 'rule', '작업 결과 작성 기준', '쉬운 말로 쓴다\n번호로만 부르지 않는다');
  await added(t.bob, t.project, 'decision', '재연결 주기', '180일로 한다');
  const reference = await added(t.lead, t.project, 'reference', '배포 절차', '비밀이 아닌 본문');
  const seen = await guidance(t.ai, t.project);
  expect(seen.rules).toMatchObject([{ id: rule.id, title: '작업 결과 작성 기준', body: '쉬운 말로 쓴다\n번호로만 부르지 않는다', approvedBy: { id: t.lead.user.publicId, kind: 'human' }, approvedByManager: false }]);
  expect(seen.decisions).toMatchObject({ total: 1, items: [{ body: '180일로 한다' }] });
  expect(seen.references).toEqual({ total: 1, items: [{ id: reference.id, title: '배포 절차', byAgent: false, at: expect.any(String) }] });
  expect(JSON.stringify(seen)).not.toContain('비밀이 아닌 본문');
  // 업무를 정하기 전에도 목록과 내용을 읽는다.
  const page = await (await t.ai.worker.get(`/worker/v1/projects/${t.project.publicId}/documents`)).json();
  expect([page.total, page.documents.map((d: Doc) => d.kind)]).toEqual([3, ['rule', 'decision', 'reference']]);
  expect(await body<Doc>(await t.ai.worker.get(`/worker/v1/documents/${reference.id}`), 'document')).toMatchObject({ body: '비밀이 아닌 본문', canEdit: false });
  // 화면의 목록: 팀원과 AI의 세션은 읽기만 한다.
  expect(await list(t.carol, t.project)).toMatchObject({ canManage: false, rule: { total: 1 }, decision: { total: 1 }, reference: { total: 1 } });
  expect((await list(t.bob, t.project)).canManage).toBe(true);
  // 폐지하면 실리지 않고 이력은 남는다.
  const retired = await body<Doc>(await act(t.bob, rule, 'retire', { reason: '더 쓰지 않음' }), 'document');
  expect(retired).toMatchObject({ retired: true, version: 2, versions: [{ version: 2, change: 'retire', reason: '더 쓰지 않음', approvedBy: { id: t.bob.user.publicId } }, { version: 1, change: 'create' }] });
  expect((await guidance(t.ai, t.project)).rules).toEqual([]);
  expect(await list(t.lead, t.project)).toMatchObject({ rule: { total: 0 }, retired: { total: 1, items: [{ id: rule.id }] } });
});

test('팀원, AI, 구성원이 아닌 사람은 등록하거나 바꾸지 못하고, 보관한 프로젝트의 문서는 누구도 바꾸지 못한다', async () => {
  const t = await team();
  const outsider = await human('바깥 사람');
  const rule = await added(t.lead, t.project, 'rule', '규칙');
  for (const who of [t.carol, outsider]) {
    await expectError(await add(who, t.project, 'reference', '문서'), 403, 'forbidden');
    await expectError(await edit(who, rule, '바꿈', '바꿈'), 403, 'forbidden');
    await expectError(await act(who, rule, 'retire'), 403, 'forbidden');
    await expectError(await act(who, rule, 'restore', { version: 1 }), 403, 'forbidden');
  }
  // 바깥 사람에게는 없는 문서와 같다.
  await expectError(await outsider.context.get(`/api/v1/documents/${rule.id}`), 403, 'forbidden');
  await expectError(await outsider.context.get(`/api/v1/projects/${t.project.publicId}/documents`), 403, 'forbidden');
  expect((await read(t.carol, rule.id)).canManage).toBe(false);

  // AI의 브라우저 세션은 읽기만 되고, 토큰으로는 참고 문서만 쓴다. DB 함수를 직접 불러도 같다.
  expect(await reasonOf(await write(t.ai.browser, `/api/v1/projects/${t.project.publicId}/documents`, { kind: 'reference', title: '문서', body: '내용' }))).toBe('session.read_only');
  expect(await reasonOf(await patchAs(t.ai.worker, `/worker/v1/documents/${rule.id}`, { title: '바꿈', body: '바꿈' }, 1))).toBe('document.request_required');
  const asAgent = (sql: string, params: unknown[]) => withScope(appPool, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, (tx) => tx.query(sql, params));
  for (const [sql, params] of [
    ["select mandu.create_document($1, 'rule', '규칙', '내용')", [t.project.publicId]],
    ["select mandu.create_document($1, 'decision', '결정', '내용')", [t.project.publicId]],
    ["select mandu.create_document(null, 'common', '규칙', '내용')", []],
    ["select mandu.retire_document($1, 1, '')", [rule.id]],
    ['select mandu.restore_document($1, 1, 1)', [rule.id]],
  ] as Array<[string, unknown[]]>) {
    await expect(asAgent(sql, params), sql).rejects.toMatchObject({ code: 'MD403' });
  }
  // 테이블을 소유한 계정으로도 승인한 사람 없는 규칙이나 AI가 승인한 규칙은 넣지 못한다.
  const insert = (approver: string | null) => owner.query("insert into mandu.documents (kind, project_id, title, body, written_by, approved_by) values ('rule', $1, '규칙', '내용', $2, $3)", [t.project.id, t.ai.user.id, approver]);
  await expect(insert(null)).rejects.toMatchObject({ code: '23514' });
  await expect(insert(t.ai.user.id)).rejects.toMatchObject({ code: '23503' });
  // 앱 계정은 표를 직접 읽지 못한다.
  await expect(appPool.query('select 1 from mandu.documents')).rejects.toMatchObject({ code: '42501' });
  await expect(appPool.query('select 1 from mandu.document_requests')).rejects.toMatchObject({ code: '42501' });

  const pending = await requested(await askNew(t.ai, t.project));
  const { version } = await projectDetail(t.lead.context, t.project.publicId);
  expect((await write(t.lead.context, `/api/v1/projects/${t.project.publicId}/archive`, {}, { expectedVersion: version })).status()).toBe(200);
  expect([await count(t.lead), (await inbox(t.lead)).total]).toEqual([0, 0]);
  await expectError(await add(t.lead, t.project, 'rule', '새 규칙'), 403, 'forbidden');
  await expectError(await edit(t.lead, rule, '바꿈', '바꿈'), 403, 'forbidden');
  await expectError(await decide(t.lead, pending, 'approve'), 403, 'forbidden');
  await expectError(await askNew(t.ai, t.project), 403, 'forbidden');
  expect(await read(t.lead, rule.id)).toMatchObject({ title: '규칙', version: 1, canManage: false });
});

test('AI가 규칙의 변경을 요청하면 소유자와 팀장의 결정함에만 나오고, 승인한 뒤에야 적용된다', async () => {
  const t = await team();
  const rule = await added(t.lead, t.project, 'rule', '작업 결과 작성 기준', '업무는 번호로 표시한다');
  const id = await requested(await askEdit(t.ai, rule, '업무는 이름으로 표시한다'));

  expect([await count(t.lead), await count(t.bob), await count(t.carol)]).toEqual([1, 1, 0]);
  expect(await inbox(t.bob)).toMatchObject({ total: 1, items: [{ id, action: 'edit', kind: 'rule', title: '작업 결과 작성 기준', stale: false, project: { id: t.project.publicId }, by: { id: t.ai.user.publicId, kind: 'agent' } }] });
  expect((await list(t.carol, t.project)).rule.items[0]!.openRequests).toBe(1);
  expect((await waiting(t.ai)).documentAsked).toMatchObject({ total: 1, items: [{ id, stale: false }] });
  const view = await body<Record<string, unknown>>(await t.lead.context.get(`/api/v1/document-requests/${id}`), 'request');
  expect(view).toMatchObject({ state: 'open', reason: '번호로는 알기 어려워서', canDecide: true, base: { body: '업무는 번호로 표시한다' }, proposed: { title: '작업 결과 작성 기준', body: '업무는 이름으로 표시한다' } });
  expect(await body(await t.carol.context.get(`/api/v1/document-requests/${id}`), 'request')).toMatchObject({ canDecide: false });

  // 승인 전에는 적용되지 않는다. 팀원도 AI도 승인하지 못한다. 워커 주소에는 승인 경로가 없다.
  expect((await guidance(t.ai, t.project)).rules[0]!.body).toBe('업무는 번호로 표시한다');
  await expectError(await decide(t.carol, id, 'approve'), 403, 'forbidden');
  expect(await reasonOf(await write(t.ai.browser, `/api/v1/document-requests/${id}/approve`))).toBe('session.read_only');
  await expectError(await post(t.ai, `/document-requests/${id}/approve`, {}), 403, 'forbidden');
  await expect(withScope(appPool, { userId: t.ai.user.id, access: 'write', channel: 'worker' }, (tx) => tx.query("select mandu.decide_document_request($1, true, '')", [id]))).rejects.toMatchObject({ code: 'MD403' });
  await expect(owner.query("update mandu.document_requests set state = 'approved', decided_by = $2, closed_at = now() where public_id = $1", [id, t.ai.user.id])).rejects.toMatchObject({ code: '23503' });
  // 요청의 내용은 올린 뒤 바뀌지 않는다.
  await expect(owner.query("update mandu.document_requests set body = '몰래 바꾼 내용' where public_id = $1", [id])).rejects.toMatchObject({ message: 'document.request_closed' });

  const approved = await decide(t.bob, id, 'approve');
  expect(await body(approved, 'request')).toMatchObject({ state: 'approved', canDecide: false, decidedBy: { id: t.bob.user.publicId } });
  expect((await guidance(t.ai, t.project)).rules).toMatchObject([{ body: '업무는 이름으로 표시한다', approvedBy: { id: t.bob.user.publicId } }]);
  expect(await read(t.lead, rule.id)).toMatchObject({ version: 2, writtenBy: { id: t.ai.user.publicId }, versions: [{ change: 'edit', requestedBy: { id: t.ai.user.publicId }, reason: '번호로는 알기 어려워서' }, {}] });
  expect([await count(t.lead), await count(t.bob)]).toEqual([0, 0]);
  expect((await waiting(t.ai)).documentAnswered).toMatchObject({ total: 1, items: [{ id, state: 'approved', documentId: rule.id }] });
  expect(await reasonOf(await decide(t.lead, id, 'reject', '늦은 반려'))).toBe('document.request_closed');
});

test('반려에는 사유가 필요하고 문서는 그대로이며, AI가 사유를 읽는다. 새 문서와 폐지의 요청도 승인하면 적용된다', async () => {
  const t = await team();
  const id = await requested(await askNew(t.ai, t.project, 'decision', '알림 시점', '만료 10일 전에 보낸다'));
  expect((await write(t.lead.context, `/api/v1/document-requests/${id}/reject`, {})).status()).toBe(400);
  expect(await reasonOf(await decide(t.lead, id, 'reject', '  '))).toBe('document.reason_required');
  expect((await decide(t.lead, id, 'reject', '아직 정하지 않음')).status()).toBe(200);
  expect((await waiting(t.ai)).documentAnswered).toMatchObject({ items: [{ id, state: 'rejected', note: '아직 정하지 않음', documentId: null }] });
  expect((await guidance(t.ai, t.project)).decisions.total).toBe(0);

  const created = await requested(await askNew(t.ai, t.project, 'rule', '배포 전 확인', '배포 전에 시험을 돌린다'));
  expect((await list(t.lead, t.project)).requests).toMatchObject([{ id: created }]);
  expect((await decide(t.lead, created, 'approve')).status()).toBe(200);
  const [rule] = (await guidance(t.ai, t.project)).rules;
  expect(rule).toMatchObject({ title: '배포 전 확인', approvedBy: { id: t.lead.user.publicId } });
  const retire = await requested(await post(t.ai, `/documents/${rule!.id}/requests`, { action: 'retire', reason: '다른 규칙과 겹침' }, 1));
  expect((await decide(t.lead, retire, 'approve')).status()).toBe(200);
  expect((await guidance(t.ai, t.project)).rules).toEqual([]);
  // 폐지한 문서의 변경은 요청할 수 없다.
  expect(await reasonOf(await post(t.ai, `/documents/${rule!.id}/requests`, { action: 'edit', body: '다시', reason: '사유' }, 2))).toBe('document.retired');
});

test('요청한 뒤 원문이 바뀌면 승인되지 않고, AI는 답이 오기 전에만 자기 요청을 거둔다', async () => {
  const t = await team();
  const codex = await agent('Codex', t.bob.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, codex.user.id]);
  const rule = await added(t.lead, t.project, 'rule', '규칙', '처음 내용');
  const id = await requested(await askEdit(t.ai, rule, 'AI의 내용'));
  expect((await edit(t.bob, rule, '규칙', '사람이 바꾼 내용')).status()).toBe(200);
  expect(await inbox(t.lead)).toMatchObject({ total: 1, items: [{ id, stale: true }] });
  expect((await waiting(t.ai)).documentAsked.items[0]!.stale).toBe(true);
  expect(await reasonOf(await decide(t.lead, id, 'approve'))).toBe('document.request_stale');
  expect(await read(t.lead, rule.id)).toMatchObject({ body: '사람이 바꾼 내용', version: 2 });
  // 비교 화면은 요청한 때의 원문과 비교한다.
  expect(await body(await t.lead.context.get(`/api/v1/document-requests/${id}`), 'request')).toMatchObject({ stale: true, base: { body: '처음 내용' } });
  // 예전 버전으로는 요청하지 못한다.
  await expectError(await askEdit(t.ai, rule, '또 다른 내용'), 409, 'version_conflict');

  await expectError(await post(codex, `/document-requests/${id}/withdraw`, {}), 403, 'forbidden');
  expect((await post(t.ai, `/document-requests/${id}/withdraw`, {})).status()).toBe(200);
  expect(await reasonOf(await post(t.ai, `/document-requests/${id}/withdraw`, {}))).toBe('document.request_closed');
  expect(await reasonOf(await decide(t.lead, id, 'approve'))).toBe('document.request_closed');
  expect([await count(t.lead), (await inbox(t.lead)).total]).toEqual([0, 0]);

  // 열린 요청은 AI마다 프로젝트 하나에 다섯까지다. 다른 AI는 따로 센다.
  for (let n = 0; n < 5; n += 1) await requested(await askNew(t.ai, t.project, 'rule', `규칙 ${n}`));
  expect(await reasonOf(await askNew(t.ai, t.project))).toBe('document.request_too_many');
  await requested(await askNew(codex, t.project));
  expect([await count(t.lead), (await inbox(t.lead)).total]).toEqual([6, 6]);
  // 구성원에서 빠진 AI는 문서도 자기 요청도 다루지 못한다.
  const [open] = (await waiting(t.ai)).documentAsked.items;
  await removeMember(owner, t.project.id, t.ai.user.id);
  await expectError(await t.ai.worker.get(`/worker/v1/documents/${rule.id}`), 403, 'forbidden');
  await expectError(await post(t.ai, `/document-requests/${open!.id}/withdraw`, {}), 403, 'forbidden');
  expect((await waiting(t.ai)).documentAsked.total).toBe(0);
});

test('AI는 참고 문서를 승인 없이 등록하고 고치며, 사람이 쓰거나 승인한 참고 문서는 변경 요청으로만 바꾼다', async () => {
  const t = await team();
  const operationId = randomUUID();
  const create = () => post(t.ai, `/projects/${t.project.publicId}/documents`, { title: '개발 서버 배포 절차', body: '1. 빌드' }, 0, operationId);
  const made = await body<Doc>(await create(), 'document', 201);
  // 같은 요청을 다시 보내도 한 건만 생긴다.
  expect((await body<Doc>(await create(), 'document', 201)).id).toBe(made.id);
  expect((await list(t.lead, t.project)).reference).toMatchObject({ total: 1, items: [{ id: made.id, approvedBy: null, writtenBy: { id: t.ai.user.publicId, kind: 'agent' } }] });
  expect((await guidance(t.ai, t.project)).references.items).toMatchObject([{ id: made.id, byAgent: true }]);
  // AI가 쓴 것은 바로 고치고, 어느 서버에서 했는지 이력에 남는다. 요청은 필요 없다고 거절된다.
  const second = await body<Doc>(await patchAs(t.ai.worker, `/worker/v1/documents/${made.id}`, { title: '개발 서버 배포 절차', body: '1. 빌드\n2. 확인' }, 1), 'document');
  expect(second).toMatchObject({ version: 2, canEdit: true });
  expect((await read(t.lead, made.id)).versions[0]).toMatchObject({ change: 'edit', approvedBy: null, device: 'dev-host' });
  expect(await reasonOf(await askEdit(t.ai, second, '다시'))).toBe('document.request_not_needed');
  expect(await reasonOf(await askNew(t.ai, t.project, 'reference'))).toBe('document.request_not_needed');
  await expectError(await patchAs(t.ai.worker, `/worker/v1/documents/${made.id}`, { title: '예전', body: '예전' }, 1), 409, 'version_conflict');

  // 사람이 한 번 고치면 그 뒤로는 AI가 직접 고치지 못한다.
  const third = await body<Doc>(await edit(t.lead, second, '개발 서버 배포 절차', '사람이 정리한 절차'), 'document');
  expect(await reasonOf(await patchAs(t.ai.worker, `/worker/v1/documents/${made.id}`, { title: '바꿈', body: '바꿈' }, 3))).toBe('document.request_required');
  const id = await requested(await askEdit(t.ai, third, 'AI가 제안한 절차'));
  expect((await decide(t.lead, id, 'approve')).status()).toBe(200);
  expect(await read(t.lead, made.id)).toMatchObject({ version: 4, body: 'AI가 제안한 절차', approvedBy: { id: t.lead.user.publicId } });
  expect(await reasonOf(await patchAs(t.ai.worker, `/worker/v1/documents/${made.id}`, { title: '바꿈', body: '바꿈' }, 4))).toBe('document.request_required');
});

test('공통 규칙은 책임지는 AI에게 모든 프로젝트에서 실리고, 본인 말고는 아무도 읽거나 바꾸지 못한다', async () => {
  const t = await team();
  const codex = await agent('Codex', t.bob.user.id);
  const second = await addProject(owner, `둘째 ${randomUUID().slice(0, 8)}`, t.bob.user.id, { [t.ai.user.id]: 'member', [codex.user.id]: 'member' });
  const rule = await body<Doc>(await addCommon(t.carol, '보고 방식', '쉬운 말로 보고한다'), 'document', 201);
  await addCommon(t.bob, '밥의 규칙', '밥의 내용');
  for (const project of [t.project, second]) {
    expect((await guidance(t.ai, project)).common).toMatchObject([{ id: rule.id, body: '쉬운 말로 보고한다', approvedByManager: true }]);
  }
  expect((await guidance(codex, second)).common).toMatchObject([{ title: '밥의 규칙' }]);
  expect(await body(await t.carol.context.get('/api/v1/common-rules'), 'rules')).toMatchObject({ items: [{ id: rule.id }], used: '보고 방식쉬운 말로 보고한다'.length, limit: 4000 });

  // 소유자와 팀장, 다른 AI에게도 없는 문서와 같다.
  for (const context of [t.lead.context, t.bob.context, codex.browser]) await expectError(await context.get(`/api/v1/documents/${rule.id}`), 403, 'forbidden');
  await expectError(await t.lead.context.get(`/api/v1/documents/${rule.id}/versions/1`), 403, 'forbidden');
  await expectError(await codex.worker.get(`/worker/v1/documents/${rule.id}`), 403, 'forbidden');
  await expectError(await edit(t.lead, rule, '바꿈', '바꿈'), 403, 'forbidden');
  await expectError(await act(t.lead, rule, 'retire'), 403, 'forbidden');
  expect((await list(t.lead, t.project)).rule.total).toBe(0);
  const page = await (await codex.worker.get(`/worker/v1/projects/${second.publicId}/documents?kind=common`)).json();
  expect(page.documents.map((d: Doc) => d.title)).toEqual(['밥의 규칙']);

  // AI의 변경 요청은 책임지는 사람에게만 간다.
  const id = await requested(await post(t.ai, '/common-rules/requests', { title: '새 공통 규칙', body: '새 내용', reason: '모든 프로젝트에서 필요함' }));
  expect([await count(t.carol), await count(t.lead), await count(t.bob)]).toEqual([1, 0, 0]);
  expect(await inbox(t.carol)).toMatchObject({ items: [{ id, kind: 'common', project: null, title: '새 공통 규칙' }] });
  await expectError(await t.lead.context.get(`/api/v1/document-requests/${id}`), 403, 'forbidden');
  await expectError(await decide(t.lead, id, 'approve'), 403, 'forbidden');
  await expectError(await decide(t.lead, id, 'reject', ''), 403, 'forbidden');
  expect((await decide(t.carol, id, 'approve')).status()).toBe(200);
  expect((await guidance(t.ai, second)).common.map((item) => item.title)).toEqual(['보고 방식', '새 공통 규칙']);
});

test('책임지는 사람이 바뀌면 새 책임자의 공통 규칙이 실리고, 앞 책임자에게 올린 요청은 누구의 것도 아니다', async () => {
  const t = await team();
  const rule = await body<Doc>(await addCommon(t.carol, '캐럴의 규칙'), 'document', 201);
  await addCommon(t.bob, '밥의 규칙');
  const id = await requested(await askEdit(t.ai, rule, '바꿀 내용'));
  await setAgentManager(migratorDb, t.ai.user.publicId, t.bob.user.publicId);
  // 책임지는 사람이 바뀌면 서버의 토큰이 끝난다. DB 함수로 새 범위를 확인한다.
  const asAgent = <T>(sql: string, params: unknown[] = []) => withScope(appPool, { userId: t.ai.user.id, channel: 'worker' }, async (tx) => (await tx.query<{ value: T }>(sql, params)).rows[0]!.value);
  expect((await asAgent<Guidance>('select mandu.project_guidance($1) as value', [t.project.publicId])).common.map((item) => item.title)).toEqual(['밥의 규칙']);
  await expect(asAgent('select mandu.document_detail($1) as value', [rule.id])).rejects.toMatchObject({ code: 'MD403' });
  await expect(asAgent('select mandu.document_request($1) as value', [id])).rejects.toMatchObject({ code: 'MD403' });
  expect(await asAgent('select mandu.my_waiting(10) as value')).toMatchObject({ documentAsked: { total: 0 } });
  expect([await count(t.carol), await count(t.bob), (await inbox(t.carol)).total]).toEqual([0, 0, 0]);
  await expectError(await decide(t.carol, id, 'approve'), 403, 'forbidden');
  await expectError(await decide(t.bob, id, 'approve'), 403, 'forbidden');
  expect(await read(t.carol, rule.id)).toMatchObject({ version: 1, openRequests: 0 });
});

const QUESTION = {
  question: '서버 재연결 주기를 며칠로 할까요?',
  background: '연결 정보가 유출되면 계속 악용될 수 있습니다.',
  options: [
    { name: '180일', impact: '1년에 두 번 다시 연결합니다', reversible: true },
    { name: '90일', impact: '1년에 네 번 다시 연결합니다', reversible: true },
  ],
  recommended: 1,
  recommendReason: '균형이 맞습니다',
  blocking: true,
};
async function question(who: Agent, project: SeededProject): Promise<{ id: string; task: string }> {
  const task = await body<{ id: string; version: number }>(await post(who, `/projects/${project.publicId}/tasks`, { title: '둘째 개발 서버 붙이기', ownerId: who.user.publicId }), 'task', 201);
  await body(await patchAs(who.worker, `/worker/v1/tasks/${task.id}`, { status: 'active' }, task.version), 'task');
  return { id: await body<string>(await post(who, `/tasks/${task.id}/decision-requests`, QUESTION), 'decisionId', 201), task: task.id };
}
const answer = (who: Human, id: string, params: Record<string, unknown>) => write(who.context, `/api/v1/decision-requests/${id}/answer`, params, { expectedVersion: 1 });

test('결정 요청에 답하며 결정 기록으로 등록하면 다른 업무의 맥락에도 실리고, 소유자나 팀장이 아니면 답변까지 거절된다', async () => {
  const t = await team();
  const mine = await agent('팀장의 AI', t.bob.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, mine.user.id]);
  const record = { title: '서버 재연결 주기: 180일', body: '180일마다 다시 연결한다' };

  const asked = await question(mine, t.project);
  expect(await body(await t.bob.context.get(`/api/v1/decision-requests/${asked.id}`), 'decision')).toMatchObject({ canRecord: true, record: null });
  // 한도를 넘는 기록은 분명한 사유로 거절되고, 답변도 남지 않는다.
  expect(await reasonOf(await answer(t.bob, asked.id, { option: 1, record: { title: '길다', body: '가'.repeat(499) } }))).toBe('document.decision_too_long');
  expect(await body(await answer(t.bob, asked.id, { option: 1, record }), 'decision')).toMatchObject({ state: 'decided', record: { title: record.title } });
  expect((await guidance(t.ai, t.project)).decisions).toMatchObject({ total: 1, items: [{ ...record, approvedBy: { id: t.bob.user.publicId } }] });
  const [saved] = (await list(t.lead, t.project)).decision.items;
  expect(await read(t.lead, saved!.id)).toMatchObject({ source: { id: asked.id, question: QUESTION.question } });
  // 업무를 지워도 결정 기록은 남는다.
  const task = await body<{ version: number }>(await t.lead.context.get(`/api/v1/tasks/${asked.task}`), 'task');
  expect((await write(t.lead.context, `/api/v1/tasks/${asked.task}/delete`, {}, { expectedVersion: task.version })).status()).toBe(200);
  expect(await read(t.lead, saved!.id)).toMatchObject({ source: null, version: 1, body: record.body });

  // 팀원인 책임자는 답할 수 있지만 등록할 수 없다.
  const other = await question(t.ai, t.project);
  expect(await body(await t.carol.context.get(`/api/v1/decision-requests/${other.id}`), 'decision')).toMatchObject({ canAnswer: true, canRecord: false });
  await expectError(await answer(t.carol, other.id, { option: 1, record }), 403, 'forbidden');
  expect(await body(await t.carol.context.get(`/api/v1/decision-requests/${other.id}`), 'decision')).toMatchObject({ state: 'open' });
  // 등록을 고르지 않으면 답변만 남는다.
  expect((await answer(t.carol, other.id, { option: 2 })).status()).toBe(200);
  expect((await list(t.lead, t.project)).decision.total).toBe(1);
});

test('한도를 넘는 등록, 수정, 복원, 승인은 분명한 사유로 거절되고, 동시에 등록해도 합계를 넘지 않는다', async () => {
  const t = await team();
  const big = await added(t.lead, t.project, 'rule', '큰 규칙', '가'.repeat(5000));
  expect(await reasonOf(await add(t.lead, t.project, 'rule', '넘침', '가'.repeat(3000)))).toBe('document.rules_too_long');
  expect(await reasonOf(await askNew(t.ai, t.project, 'rule', '넘침', '가'.repeat(3000)))).toBe('document.rules_too_long');
  expect(await reasonOf(await add(t.lead, t.project, 'decision', '결정', '가'.repeat(499)))).toBe('document.decision_too_long');
  expect(await reasonOf(await add(t.lead, t.project, 'reference', '문서', '가'.repeat(20_001)))).toBe('document.body_too_long');
  expect(await reasonOf(await add(t.lead, t.project, 'reference', '가'.repeat(121)))).toBe('document.title_too_long');
  expect(await reasonOf(await add(t.lead, t.project, 'reference', ' ', '내용'))).toBe('document.title_required');
  expect(await reasonOf(await addCommon(t.lead, '공통', '가'.repeat(4000)))).toBe('document.common_too_long');
  // 요청할 때는 자리가 있었어도 승인할 때 넘으면 거절된다.
  const id = await requested(await askNew(t.ai, t.project, 'rule', '요청', '가'.repeat(2500)));
  const results = await Promise.all([1, 2].map((n) => add(t.lead, t.project, 'rule', `동시 ${n}`, '가'.repeat(2000))));
  expect(results.map((r) => r.status()).sort()).toEqual([201, 400]);
  expect(await reasonOf(await decide(t.lead, id, 'approve'))).toBe('document.rules_too_long');
  expect((await body<{ state: string }>(await t.lead.context.get(`/api/v1/document-requests/${id}`), 'request')).state).toBe('open');
  // 앞의 등록이 아직 끝나지 않았으면 뒤의 등록은 기다렸다가 합계를 다시 센다. 서로를 보지 못한 채 함께 넘기지 못한다.
  const other = await addProject(owner, `동시 등록 ${randomUUID().slice(0, 8)}`, t.lead.user.id);
  const create = (tx: { query(sql: string, params: unknown[]): Promise<unknown> }, title: string) => tx.query("select mandu.create_document($1, 'rule', $2, $3)", [other.publicId, title, '가'.repeat(5000)]);
  let second: Promise<unknown> = Promise.resolve();
  await withScope(appPool, { userId: t.lead.user.id, access: 'write' }, async (tx) => {
    await create(tx, '앞');
    second = withScope(appPool, { userId: t.lead.user.id, access: 'write' }, (later) => create(later, '뒤')).catch((error: Error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(await second).toBe('document.rules_too_long');

  // 폐지하면 자리가 나고, 자리가 없으면 복원할 수 없다.
  const retired = await body<Doc>(await act(t.lead, big, 'retire'), 'document');
  expect((await decide(t.lead, id, 'approve')).status()).toBe(200);
  await added(t.lead, t.project, 'rule', '채움', '가'.repeat(2000));
  expect(await reasonOf(await act(t.lead, retired, 'restore', { version: 1 }))).toBe('document.rules_too_long');
  // 건수의 한도.
  for (let n = 0; n < 17; n += 1) await added(t.lead, t.project, 'rule', `짧은 규칙 ${n}`, '짧게');
  expect(await reasonOf(await add(t.lead, t.project, 'rule', '스물한째', '짧게'))).toBe('document.too_many');
  expect((await guidance(t.ai, t.project)).rules).toHaveLength(20);
});

test('이전 내용을 복원하면 새 버전이 되고, 폐지한 문서도 복원하면 다시 실린다. 예전 버전으로는 바꾸지 못한다', async () => {
  const t = await team();
  const first = await added(t.lead, t.project, 'rule', '규칙', '첫 내용');
  const second = await body<Doc>(await edit(t.bob, first, '규칙', '둘째 내용'), 'document');
  await expectError(await edit(t.lead, first, '규칙', '늦은 내용'), 409, 'version_conflict');
  await expectError(await act(t.lead, first, 'retire'), 409, 'version_conflict');
  expect(await reasonOf(await edit(t.lead, second, '규칙', '둘째 내용'))).toBe('document.no_changes');
  expect(await body(await t.carol.context.get(`/api/v1/documents/${first.id}/versions/1`), 'version')).toMatchObject({ body: '첫 내용' });
  await expectError(await t.carol.context.get(`/api/v1/documents/${first.id}/versions/9`), 403, 'forbidden');
  expect(await reasonOf(await act(t.lead, second, 'restore', { version: 9 }))).toBe('document.version_invalid');
  const third = await body<Doc>(await act(t.lead, second, 'restore', { version: 1 }), 'document');
  expect(third).toMatchObject({ version: 3, body: '첫 내용', versions: [{ change: 'restore', restoredFrom: 1, approvedBy: { id: t.lead.user.publicId } }, {}, {}] });
  const gone = await body<Doc>(await act(t.lead, third, 'retire'), 'document');
  expect(await reasonOf(await edit(t.lead, gone, '규칙', '폐지한 뒤'))).toBe('document.retired');
  await body(await act(t.lead, gone, 'restore', { version: 2 }), 'document');
  expect((await guidance(t.ai, t.project)).rules).toMatchObject([{ body: '둘째 내용' }]);
  // 버전을 올리지 않고 고치거나 종류를 바꾸는 길은 표에서도 막힌다.
  await expect(owner.query("update mandu.documents set body = '이력 없이' where public_id = $1", [first.id])).rejects.toMatchObject({ message: 'document.version_invalid' });
  await expect(owner.query("update mandu.documents set kind = 'reference', version = version + 1 where public_id = $1", [first.id])).rejects.toMatchObject({ message: 'document.version_invalid' });
});

test('보이지 않는 문자는 저장되지 않고, 결정 기록이 많으면 최근 것부터 정한 양까지 싣고 전체 건수를 알린다', async () => {
  const t = await team();
  const hidden = '보이는 글\u200b\u202e\u{E0041}\u{E0042}\ufeff\u3164 끝 👨‍👩‍👧';
  const id = await requested(await askNew(t.ai, t.project, 'rule', '숨은\u200b 글', hidden));
  expect(await body(await t.lead.context.get(`/api/v1/document-requests/${id}`), 'request')).toMatchObject({ proposed: { title: '숨은 글', body: '보이는 글 끝 👨‍👩‍👧' } });
  await owner.query(
    `insert into mandu.documents (kind, project_id, title, body, written_by, approved_by, changed_at)
     select 'decision', $1, '결정 ' || n, repeat('가', 390), $2, $2, now() - make_interval(mins => n) from generate_series(1, 30) n`,
    [t.project.id, t.lead.user.id],
  );
  const { decisions } = await guidance(t.ai, t.project);
  expect([decisions.total, decisions.items.length, decisions.items[0]!.title]).toEqual([30, 10, '결정 1']);
  const page = await (await t.ai.worker.get(`/worker/v1/projects/${t.project.publicId}/documents?kind=decision&limit=10&offset=25`)).json();
  expect([page.total, page.documents.length]).toEqual([30, 5]);
});

test('결정 요청과 AI가 정한 사항의 보이지 않는 문자는 저장되지 않고, 사람이 보낸 글에 있으면 조용히 빼지 않고 거절한다', async () => {
  const t = await team();
  const mine = await agent('팀장의 AI', t.bob.user.id);
  await owner.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'member')", [t.project.id, mine.user.id]);
  const isolate = (text: string) => `\u2067${text.split(' ').map((word) => `\u2066${word}\u2069`).join(' ')}\u2069\u202e`;
  const hidden = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;

  // 질문, 배경, 선택지, 권장 사유, 설명, 정한 사항과 그 이력에 남지 않는다.
  const task = await body<{ id: string; version: number }>(await post(mine, `/projects/${t.project.publicId}/tasks`, { title: '업무', ownerId: mine.user.publicId }), 'task', 201);
  await body(await patchAs(mine.worker, `/worker/v1/tasks/${task.id}`, { status: 'active' }, task.version), 'task');
  const dirty = { ...QUESTION, question: isolate(QUESTION.question), background: isolate('배경 글'), recommendReason: isolate('사유 글'), options: QUESTION.options.map((o) => ({ ...o, name: isolate(o.name), impact: isolate(o.impact) })) };
  const id = await body<string>(await post(mine, `/tasks/${task.id}/decision-requests`, dirty), 'decisionId', 201);
  const path = `/api/v1/decision-requests/${id}`;
  expect((await write(t.bob.context, `${path}/clarify`, {}, { expectedVersion: 1 })).status()).toBe(200);
  expect((await post(mine, `/decision-requests/${id}/explain`, { text: isolate('설명 글') })).status()).toBe(200);
  expect((await post(mine, `/tasks/${task.id}/agent-decisions`, { content: isolate('정한 내용'), reason: isolate('정한 사유') })).status()).toBe(201);
  expect(await body(await t.bob.context.get(path), 'decision')).toMatchObject({ question: QUESTION.question, options: QUESTION.options, notes: [{ kind: 'ask' }, { body: '설명 글' }] });
  expect(JSON.stringify(await body(await t.bob.context.get(`/api/v1/tasks/${task.id}`), 'task'))).not.toMatch(hidden);

  // 답변과 함께 등록할 글에 있으면 답변까지 거절한다. 예전에 저장된 질문을 그대로 옮긴 경우도 같다.
  const send = (record: Record<string, string>) => write(t.bob.context, `${path}/answer`, { option: 1, record }, { expectedVersion: 3 });
  expect(await reasonOf(await send({ title: isolate('재연결 주기'), body: '180일' }))).toBe('document.hidden_characters');
  expect(await reasonOf(await send({ title: '재연결 주기', body: isolate('허용 금지') }))).toBe('document.hidden_characters');
  expect(await body(await t.bob.context.get(path), 'decision')).toMatchObject({ state: 'open' });
  expect((await send({ title: '재연결 주기', body: ' 결정: 180일\r\n👨‍👩‍👧 ❤️ ' })).status()).toBe(200);
  expect((await list(t.lead, t.project)).decision.items).toMatchObject([{ title: '재연결 주기' }]);

  // 사람이 직접 등록하고 고치는 글, 공통 규칙, 반려 사유도 같다.
  expect(await reasonOf(await add(t.lead, t.project, 'rule', '규칙', isolate('허용 금지')))).toBe('document.hidden_characters');
  expect(await reasonOf(await addCommon(t.lead, isolate('규칙 이름')))).toBe('document.hidden_characters');
  const rule = await added(t.lead, t.project, 'rule', '규칙');
  expect(await reasonOf(await edit(t.lead, rule, '규칙', isolate('허용 금지')))).toBe('document.hidden_characters');
  const asked = await requested(await askEdit(t.ai, rule, isolate('바꿀 내용')));
  expect(await reasonOf(await decide(t.lead, asked, 'reject', isolate('반려 사유')))).toBe('document.hidden_characters');
  // AI의 요청은 뺀 글을 사람이 보고, 본 글이 그대로 적용된다.
  const seen = await body<{ proposed: { body: string } }>(await t.lead.context.get(`/api/v1/document-requests/${asked}`), 'request');
  expect(seen.proposed.body).toBe('바꿀 내용');
  expect((await decide(t.lead, asked, 'approve')).status()).toBe(200);
  expect((await read(t.lead, rule.id)).body).toBe(seen.proposed.body);
});

test('화면이 빼는 보이지 않는 문자는 서버가 빼는 것과 같다', async () => {
  // 글자와 그림 글자가 있는 영역(U+1에서 U+1FFFF)과 꼬리표 문자(U+E0000대)의 문자마다, 글자 뒤와 그림 글자 뒤에 놓아 본다.
  const { rows } = await owner.query<{ code: number; plain: boolean; emoji: boolean }>(
    `select n as code, mandu_private.strip_hidden('가' || chr(n) || '나') <> '가' || chr(n) || '나' as plain, mandu_private.strip_hidden('😀' || chr(n) || '나') <> '😀' || chr(n) || '나' as emoji
     from (select generate_series(1, 131071) n union all select generate_series(917504, 921599)) codes where n not between 55296 and 57343 and n <> 13`,
  );
  const wrong = rows.filter(({ code, plain, emoji }) => {
    const letter = String.fromCodePoint(code);
    return (stripHidden(`가${letter}나`) !== `가${letter}나`) !== plain || (stripHidden(`😀${letter}나`) !== `😀${letter}나`) !== emoji;
  });
  expect(wrong).toEqual([]);
  const samples = ['👨‍👩‍👧 ❤️‍🔥 1️⃣ ™️', '가\ufe0f\u200d나', '😀\u200d\u200d끝', 'a\r\nb\rc', '😀\u200b\u200d나'];
  for (const text of samples) expect((await owner.query('select mandu_private.strip_hidden($1) as text', [text])).rows[0].text, JSON.stringify(text)).toBe(stripHidden(text));
});
