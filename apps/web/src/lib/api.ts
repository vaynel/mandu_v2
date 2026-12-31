/* Mandu API 호출. 쓰기 요청에는 요청 번호와 대상의 예상 버전을 붙인다. */

/** 권한은 팀장(admin)과 팀원(member) 두 가지. 소유자(owner)는 프로젝트를 만든 사람이다. */
export type Role = 'owner' | 'admin' | 'member';
export type GrantableRole = Exclude<Role, 'owner'>;

/** 계정의 종류. AI 팀원(agent)은 화면에서 사람과 구분해 보인다. */
export type Kind = 'human' | 'agent';

export interface Me {
  id: string;
  displayName: string;
  kind: Kind;
  isInstallAdmin: boolean;
  canCreateProjects: boolean;
}

export interface TaskNotice {
  changeFields: string[];
  id: string;
  kind: 'review' | 'approval' | 'returned' | 'agentReview' | 'reviewerLeft' | 'reinspect' | 'request' | 'decision';
  projectId: string;
  project: string;
  taskId: string;
  decisionId: string | null;
  title: string;
  at: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  timeZone: string;
  role: Role;
  state: 'active' | 'archived';
  version: number;
}

export interface DeletionImpact {
  name: string;
  version: number;
  state: ProjectSummary['state'];
  reauthUntil: string | null;
  members: number;
  tasks: number;
  documents: number;
  active: number;
  review: number;
  unconfirmedRuns: number;
  ongoing: Array<{ id: string; title: string; status: 'active' | 'review' }>;
  repository: { connected: boolean; name: string | null };
}

export interface PendingDeletion {
  id: string;
  name: string;
  version: number;
  priorState: ProjectSummary['state'];
  requestedAt: string;
  undoUntil: string;
}

export interface Member {
  id: string;
  displayName: string;
  /** AI 팀원은 언제나 member다. */
  role: Role;
  kind: Kind;
  /** AI 팀원을 책임지는 사람. 사람 구성원은 null. */
  managedBy: { displayName: string } | null;
}

export interface ProjectDetail extends ProjectSummary {
  mockRuns?: boolean;
  /** 스스로 나갈 수 있는지. 서버가 판단한다. */
  canLeave: boolean;
  members: Member[];
}

export interface ReceivedInvitation {
  id: string;
  projectName: string;
  /** owner이면 소유권 이전 요청이다. */
  role: Role;
  invitedBy: string;
  invitedByKind: Kind;
  /** 내가 책임지는 AI 팀원에게 온 초대이면 그 AI 계정. 나에게 온 초대이면 null. */
  for: Person | null;
  expiresAt: string;
}

export interface SentInvitation {
  id: string;
  /** owner이면 소유권 이전 요청이다. */
  role: Role;
  account: Person;
  invitedBy: string;
  invitedByKind: Kind;
  expiresAt: string;
}

export type TaskStatus = 'todo' | 'active' | 'review' | 'done' | 'canceled';
export type Priority = 'urgent' | 'high' | 'normal' | 'low';

export interface Person {
  id: string;
  displayName: string;
  kind: Kind;
}

export interface Step {
  /** 기본 흐름의 단계 이름표. 화면이 이 값으로 표시 언어에 맞는 말을 고른다. */
  key: string;
  label: string;
  /** step은 작업, gate는 판단(리뷰, 승인). */
  shape: 'step' | 'gate';
  /** 판단 단계에서 되돌릴 때 가는 단계의 순서. */
  backTo: number | null;
}

export interface TaskCard {
  reviewer?: Person | null;
  id: string;
  title: string;
  status: TaskStatus;
  priority: Priority;
  owner: Person | null;
  start: string | null;
  due: string | null;
  parentId: string | null;
  reviewRequired: boolean;
  docsRequired: boolean;
  version: number;
  /** 완료하거나 취소한 시각. */
  closedAt: string | null;
  /** 업무 흐름도의 단계. 업무마다 하나씩 가진다. */
  steps: Step[];
  /** 지금 있는 단계의 순서(1부터). 시작 전이면 null. */
  stepPosition: number | null;
  /** 이번에 시작한 뒤 도달한 마지막 단계. */
  flowLocked?: number;
  /** 내가 이 업무의 항목을 고칠 수 있는지. 서버가 역할과 담당 범위로 판단한다. */
  canEdit: boolean;
  /** 지금 단계를 내가 넘기거나 되돌릴 수 있는지. 판단 단계는 책임자가 아닌 사람이 맡기도 한다. */
  canAdvance: boolean;
  /** 아직 끝나지 않은 선행 업무의 수. 0이 아니면 시작할 수 없다. */
  waitingOn: number;
  /** 보류 중이면 단계를 옮길 수 없다. */
  onHold: boolean;
  /** 열려 있는 수정 요청의 수. */
  openRequests: number;
  /** 작업이 멈춘 결정 요청의 답을 기다리는지. 참이면 리뷰로 넘기거나 완료할 수 없다. */
  decisionPending: boolean;
  subtasks: { total: number; open: number };
}

export interface LinkedTask {
  id: string;
  title: string;
  status: TaskStatus;
}

/** 업무가 한 번 바뀐 기록. 항목마다 이전 값과 새 값을 가진다. */
export interface TaskRevision {
  version: number;
  at: string;
  by: string | null;
  /** 바꾼 사람의 종류. AI 팀원이 통과시키거나 승인한 것을 사람이 한 것과 구분한다. */
  byKind: Kind | null;
  /** 수정 요청을 승인해 반영한 변경이면 그 요청을 올린 사람. */
  requestedBy: string | null;
  requestedByKind: Kind | null;
  /** AI 팀원이 한 변경이면 그 요청을 보낸 서버의 이름. 사람이 브라우저로 한 변경은 null. */
  device: string | null;
  changes: Record<string, { from: unknown; to: unknown }>;
}

/** 수정 요청으로 바꾸자고 할 수 있는 항목. */
export type RequestableChanges = Pick<TaskChanges, 'title' | 'goal' | 'criteria' | 'ownerId' | 'priority' | 'start' | 'due'>;

export interface ChangeRequest {
  id: string;
  state: 'open' | 'approved' | 'rejected' | 'canceled';
  note: string;
  changes: Record<string, unknown>;
  createdAt: string;
  ownerName: string | null;
  /** 책임자로 제안한 계정의 종류. */
  ownerKind: Kind | null;
  requestedBy: Person | null;
  decidedBy: string | null;
  decidedByKind: Kind | null;
  decisionNote: string | null;
  decidedAt: string | null;
  /** 내가 승인할 수 있는지. */
  canDecide: boolean;
  /** 내가 반려할 수 있는지. AI 팀원은 승인만 할 수 있다. */
  canReject: boolean;
  canCancel: boolean;
}

/** AI 팀원이 책임지는 사람에게 묻는 것 하나. 질문, 배경, 선택지는 올린 뒤 바뀌지 않는다. */
export interface DecisionRequest {
  id: string;
  /** 답할 때 함께 보낸다. 그사이 설명이 붙었으면 서버가 거절한다. */
  version: number;
  /** open: 결정 대기, clarify: 추가 설명 대기, decided: 결정 완료, withdrawn: AI가 거둠, closed: 업무가 끝났거나 책임자가 바뀌어 종료 */
  state: 'open' | 'clarify' | 'decided' | 'withdrawn' | 'closed';
  question: string;
  background: string;
  options: Array<{ name: string; impact: string; reversible: boolean }>;
  /** 권장안의 순서(1부터). */
  recommended: number;
  recommendReason: string;
  /** 답이 올 때까지 작업이 멈췄는지. */
  blocking: boolean;
  dueAt: string | null;
  deferred: boolean;
  requestedBy: Person | null;
  createdAt: string;
  askedAt: string;
  closedAt: string | null;
  /** 사람의 추가 설명 요청(ask)과 AI의 설명(explain). 오간 순서대로. */
  notes: Array<{ kind: 'ask' | 'explain'; body: string; by: Person | null; at: string }>;
  /** text는 고른 선택지의 이름이거나 직접 입력한 글(option이 null)이다. */
  answer: { option: number | null; text: string; comment: string | null; by: Person | null; byManager: boolean; at: string } | null;
  /** 답할 사람의 이름. 책임지는 사람이 프로젝트를 떠났으면 null. */
  answerer: string | null;
  canAnswer: boolean;
  /** 답하면서 프로젝트 결정 기록에 등록할 수 있는지(소유자와 팀장). */
  canRecord: boolean;
  /** 답하면서 등록한 결정 기록. */
  record: { id: string; title: string; retired: boolean } | null;
}

/** 결정 화면이 읽는 요청. 어느 업무의 것인지를 함께 싣는다. */
export interface DecisionPage extends DecisionRequest {
  now: string;
  project: { id: string; name: string };
  task: { id: string; title: string };
}

/** AI가 스스로 정한 내용과 사유. */
export interface AgentDecision {
  id: string;
  content: string;
  reason: string;
  by: Person | null;
  at: string;
}

export interface TaskFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
  uploadedBy: string | null;
  uploadedByKind: Kind | null;
  canRemove: boolean;
}

export interface TaskDetail extends TaskCard {
  reviewerOptions?: string[];
  currentReviewerOptions?: string[];
  projectId: string;
  goal: string;
  criteria: string;
  /** 작업 결과. 바뀐 곳으로 가는 주소, 확인한 방법과 실제 데이터를 적는다. */
  result: string;
  statusReason: string | null;
  createdBy: Person | null;
  createdAt: string;
  updatedAt: string;
  parent: { id: string; title: string } | null;
  children: TaskCard[];
  /** 이 업무보다 먼저 끝나야 하는 업무. */
  predecessors: LinkedTask[];
  /** 이 업무가 끝나기를 기다리는 업무. */
  successors: LinkedTask[];
  hold: { reason: string; at: string; by: string | null; byKind: Kind | null } | null;
  /** 수정 이력. 최근 것부터. */
  history: TaskRevision[];
  changeRequests: ChangeRequest[];
  /** AI 팀원의 결정 요청. 끝나지 않은 것이 먼저다. */
  decisions: DecisionRequest[];
  /** 결정 요청의 전체 건수. decisions에는 30건까지만 있다. */
  decisionTotal: number;
  /** AI가 스스로 정한 사항. 최근 것부터. */
  agentDecisions: AgentDecision[];
  /** 내가 이 업무를 고칠 수 없어 수정을 요청해야 하는지. */
  canRequest: boolean;
  /** 작업 결과에 붙인 화면 그림. */
  files: TaskFile[];
  /** 내가 이 업무에 그림을 붙일 수 있는지. */
  canAttach: boolean;
  canManage: boolean;
}

/** 내 결정함의 한 줄. 리뷰를 기다리는 업무이거나 수정 요청이다. */
export interface DecisionItem {
  /** 줄을 구분하는 값. 리뷰는 업무, 수정 요청은 그 요청의 식별자다. */
  id: string;
  project: { id: string; name: string };
  task: { id: string; title: string; parentTitle: string | null };
  /** 업무가 지금 있는 단계. 시작 전이면 null. */
  step: Pick<Step, 'key' | 'label'> | null;
  owner: Person | null;
  /** 리뷰로 넘긴 사람 또는 수정을 요청한 사람. */
  by: Person | null;
  /** 리뷰로 넘어온 시각 또는 요청한 시각. */
  at: string;
}

/** 오래 기다린 것부터 싣는다. total이 items의 수보다 크면 넘친 것이다. */
export interface DecisionGroup {
  total: number;
  items: DecisionItem[];
}

/** 문서의 종류. rule: 작업 규칙, decision: 결정 기록, reference: 참고 문서, common: 내 공통 규칙 */
export type DocumentKind = 'rule' | 'decision' | 'reference' | 'common';

export interface DocumentContent {
  title: string;
  body: string;
}

export interface DocumentSummary {
  id: string;
  kind: DocumentKind;
  title: string;
  version: number;
  retired: boolean;
  writtenBy: Person | null;
  /** 이 버전을 직접 쓰거나 승인한 사람. null이면 AI가 승인 없이 쓴 참고 문서다. */
  approvedBy: Person | null;
  changedAt: string;
  /** 답을 기다리는 변경 요청의 수. */
  openRequests: number;
}

/** AI의 문서 변경 요청 한 줄. */
export interface DocumentRequestSummary {
  id: string;
  action: 'create' | 'edit' | 'retire';
  kind: DocumentKind;
  /** 새 문서의 요청이면 승인하기 전에는 null. */
  documentId: string | null;
  title: string;
  by: Person | null;
  at: string;
  /** 요청한 뒤 원문이 바뀌어 승인할 수 없는지. */
  stale: boolean;
}

interface DocumentGroup {
  total: number;
  items: DocumentSummary[];
}

export interface DocumentList {
  rule: DocumentGroup;
  decision: DocumentGroup;
  reference: DocumentGroup;
  retired: DocumentGroup;
  requests: DocumentRequestSummary[];
  canManage: boolean;
  /** 적용 중인 작업 규칙의 합계와 한도(글자 수). */
  used: number;
  limit: number;
}

export interface CommonRuleList {
  items: DocumentSummary[];
  requests: DocumentRequestSummary[];
  used: number;
  limit: number;
}

export interface DocumentVersion {
  version: number;
  change: 'create' | 'edit' | 'retire' | 'restore';
  restoredFrom: number | null;
  reason: string;
  writtenBy: Person | null;
  approvedBy: Person | null;
  /** 변경 요청을 승인한 것이면 그 요청을 올린 AI. */
  requestedBy: Person | null;
  device: string | null;
  at: string;
}

export interface DocumentDetail extends DocumentSummary {
  body: string;
  project: { id: string; name: string } | null;
  /** 결정 요청에 답하며 등록한 것이면 그 요청. */
  source: { id: string; question: string } | null;
  /** 최근 것부터 50건. */
  versions: DocumentVersion[];
  requests: DocumentRequestSummary[];
  canManage: boolean;
}

export interface DocumentRequestDetail extends DocumentRequestSummary {
  state: 'open' | 'approved' | 'rejected' | 'withdrawn';
  reason: string;
  project: { id: string; name: string } | null;
  /** 바꿀 내용. 폐지 요청이면 null. */
  proposed: DocumentContent | null;
  /** 요청한 때의 원문. 새 문서의 요청이면 null. */
  base: DocumentContent | null;
  decidedBy: Person | null;
  note: string | null;
  decidedAt: string | null;
  canDecide: boolean;
}

export interface Decisions {
  now: string;
  /** 내 답변을 기다리는 AI의 결정 요청. 두 묶음 모두 기한이 빠른 순서다. */
  decision: { total: number; items: Array<DecisionItem & { question: string; recommended: string; blocking: boolean; dueAt: string | null }> };
  deferred: Decisions['decision'];
  /** 내 승인을 기다리는 문서 변경 요청. 공통 규칙의 요청이면 project가 null이다. */
  document: { total: number; items: Array<DocumentRequestSummary & { project: { id: string; name: string } | null }> };
  /** 내 리뷰를 기다리는 업무. */
  review: DecisionGroup;
  /** 내 승인을 기다리는 수정 요청. */
  request: DecisionGroup;
  /** 내가 올려 아직 답이 없는 수정 요청. */
  sent: DecisionGroup;
}

/** attention은 작업 중인데 30분 이상 활동이 없는 것이다. 서버가 조회할 때 계산한다. */
export type AgentWorkState = 'working' | 'waiting' | 'attention' | 'ended';

/** AI의 대화 하나가 업무 하나를 붙잡고 일한 동안. */
export interface AgentWork {
  id: string;
  agent: Person | null;
  device: string | null;
  /** AI 도구의 종류(claude-code, codex, antigravity). */
  tool: string;
  state: AgentWorkState;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
}

/** AI가 남긴 진행 상황. 비어 있는 칸은 빈 글이다. */
export interface Progress {
  repository?: string | null;
  branch?: string | null;
  unpushed?: boolean | null;
  done: string;
  remaining: string;
  next: string;
  by: Person | null;
  device: string | null;
  at: string;
}

export interface ProjectAgentWork {
  /** 서버의 지금 시각. */
  now: string;
  total: number;
  items: Array<AgentWork & { task: { id: string; title: string }; progress: Progress | null }>;
}

/** 대시보드의 요약. 처리할 사항은 내 결정함에서 이 프로젝트의 것만 고른 것이다. */
export interface ProjectDashboard {
  /** id는 눌러서 갈 곳의 식별자다: 결정 요청, 문서 변경 요청, 업무(리뷰와 수정 요청). 3건까지. */
  inbox: { total: number; items: Array<{ kind: 'decision' | 'document' | 'review' | 'request'; id: string; title: string; dueAt?: string }> };
  /** 상위 업무의 상태별 건수. 취소한 것은 세지 않는다. */
  tasks: Record<'todo' | 'active' | 'review' | 'done', number>;
  recentDone: RecentItem[];
  recentDecisions: RecentItem[];
  /** 주의할 업무. 급한 것부터 50건까지. */
  watch: { total: number; items: WatchedTask[] };
}

export interface RecentItem {
  id: string;
  title: string;
  at: string;
}

export interface WatchedTask {
  id: string;
  title: string;
  /** 마감까지 남은 날. 지났으면 음수, 3일보다 멀거나 마감이 없으면 null. */
  dueIn: number | null;
  onHold: boolean;
  /** 끝나지 않은 선행 업무의 수. 시작 전일 때만 센다. */
  waitingOn: number;
}

export interface MockLimits {
  version: number;
  enabled: boolean;
  parallelism: number | null;
  minutes: number | null;
  daily: number | null;
}
type MockState = 'off' | 'queued' | 'claimed' | 'running' | 'stopping' | 'check' | 'stopped' | 'completed' | 'failed';
export interface MockStatus {
  runId: string | null;
  state: MockState;
  device: string | null;
  reason: string | null;
  canAllow: boolean;
  canStop: boolean;
  canConfirm: boolean;
  history: Array<{ state: MockState; at: string; actor: string | null; device: string | null; reason: string }>;
}

export interface TaskAgentWork {
  now: string;
  /** 지금 이어진 대화. 없으면 마지막에 끝난 것 하나. */
  sessions: AgentWork[];
  progress: Progress | null;
  /** 최근 것부터 50건까지. */
  log: Array<{ kind: 'started' | 'resumed' | 'progress' | 'ended'; at: string; by: Person | null; device: string | null; /** 진행 상황에는 도구가 없다. */ tool: string | null }>;
  logTotal: number;
}

/** 수정할 때 보낼 수 있는 항목. 넘긴 것만 바뀐다. */
export interface TaskChanges {
  title?: string;
  goal?: string;
  criteria?: string;
  result?: string;
  ownerId?: string | null;
  priority?: Priority;
  start?: string | null;
  due?: string | null;
  reviewRequired?: boolean;
  docsRequired?: boolean;
  /** 시작(active)과 시작 취소(todo)만 한다. 그 뒤의 이동은 step으로 한다. */
  status?: 'todo' | 'active';
  /** 다음 단계로 넘기거나(next) 판단 단계에서 되돌린다(back). */
  step?: 'next' | 'back';
  reviewerId?: string | null;
  before?: string | null;
}

/** AI 팀원이 붙은 서버. 서버는 "이 OS 계정에서 이 AI로 접속하는 설치 하나"다. */
export interface AgentDevice {
  id: string;
  /** 책임지는 사람이 정한 이름. */
  name: string;
  /** 서버가 스스로 알려 준 호스트 이름과 명령의 버전. 믿는 값이 아니라 보여 주기만 한다. */
  reportedHost: string;
  clientVersion: string;
  createdAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
  /** live: 쓸 수 있는 토큰이 있음. expired: 끊지는 않았지만 토큰이 끝남(다시 붙여야 함). disconnected: 끊음. */
  state: 'live' | 'expired' | 'disconnected';
  tokenExpiresAt: string | null;
}

/** 아직 쓰지 않은 등록 코드. 원문은 만든 응답에만 한 번 있고 여기에는 없다. */
export interface OpenEnrollment {
  id: string;
  deviceName: string;
  /** 다시 붙이는 코드이면 그 서버. 새 서버의 코드이면 null. */
  deviceId: string | null;
  createdAt: string;
  expiresAt: string;
}

/** 내가 책임지는 AI 팀원. */
export interface MyAgent {
  id: string;
  displayName: string;
  disabled: boolean;
  devices: AgentDevice[];
  enrollments: OpenEnrollment[];
}

/** 방금 만든 등록 코드. code는 이 응답에만 있다. 상태에 오래 두지 않고, 주소나 저장소에 넣지 않는다. */
export interface IssuedEnrollment {
  id: string;
  deviceName: string;
  expiresAt: string;
  code?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const ACCESS_DENIED = 'mandu:access-denied';
export const SESSION_ENDED = 'mandu:session-ended';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' }, ...init });
  } catch {
    throw new ApiError(0, 'network', 'Network error');
  }
  if (response.status === 403 && path !== '/api/v1/projects') window.dispatchEvent(new Event(ACCESS_DENIED));
  if (response.status === 401) window.dispatchEvent(new Event(SESSION_ENDED));
  const text = await response.text();
  let body: unknown;
  try {
    body = text === '' ? {} : JSON.parse(text);
  } catch {
    body = {};
  }
  if (!response.ok) {
    const error = body as { code?: unknown; message?: unknown };
    throw new ApiError(response.status, typeof error.code === 'string' ? error.code : 'unavailable', typeof error.message === 'string' ? error.message : '');
  }
  return body as T;
}

/** 상태를 바꾸는 요청. 새로 만드는 요청의 예상 버전은 0이다. */
function write<T>(path: string, params: object = {}, expectedVersion = 0, method: 'POST' | 'PATCH' = 'POST', operationId: string = crypto.randomUUID()): Promise<T> {
  return request<T>(path, {
    method,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ update: { operationId, expectedVersion }, params }),
  });
}

const project = (id: string) => `/api/v1/projects/${encodeURIComponent(id)}`;
const invitation = (id: string) => `/api/v1/invitations/${encodeURIComponent(id)}`;
const decision = (id: string) => `/api/v1/decision-requests/${encodeURIComponent(id)}`;
const document = (id: string) => `/api/v1/documents/${encodeURIComponent(id)}`;
const documentRequest = (id: string) => `/api/v1/document-requests/${encodeURIComponent(id)}`;
const task = (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}`;

export type Verdict = 'pass' | 'changes';
export interface InspectionInput {
  verdict: Verdict;
  opinion: string;
  results: Verdict[];
  heads: Array<{ number: number; head: string }>;
}
export interface Inspection extends Omit<InspectionInput, 'verdict'> {
  verdict: Verdict | 'exception' | 'solo';
  reference: string;
  reason: 'commit' | 'linked' | 'unlinked' | 'goal' | 'criteria' | 'participated' | 'reopened' | 'superseded' | 'flow' | 'exception' | 'unavailable' | null;
  creator: boolean;
  by: Person;
  at: string;
  step: string;
  criteria: string[];
  revision: number;
}
export interface Inspections {
  version: number; revision: number; total: number; canPass: boolean; canRecord: boolean; canMove: boolean;
  canSolo: boolean; criteria: string[]; reference: string; items: Inspection[];
}

export interface Pulls {
  editable: boolean;
  items: Array<{ number: number; url: string | null; checkedAt: string; current: null | {
    title: string; state: 'open' | 'draft' | 'closed' | 'merged'; checks: 'success' | 'failure' | 'pending' | 'none'; head: string;
  } }>;
}

export interface PersonaFields {
  name: string;
  role: string;
  approach: string;
  decide: string;
  ask: string;
}
export interface PersonaRevision {
  by: Person;
  at: string;
  version: number;
  fields: PersonaFields | null;
  restricted: boolean | null;
  editors: Person[] | null;
}
export interface PersonaSettings {
  version: number;
  canEdit: boolean;
  canConfigure: boolean;
  members: Array<Person & { role: Role }>;
  restricted: boolean;
  editors: Person[];
  history: PersonaRevision[];
}

export const api = {
  personas: (id: string, agent: string | null, before?: number) => {
    const query = new URLSearchParams();
    if (agent) query.set('agent', agent);
    if (before) query.set('before', String(before));
    return request<PersonaSettings>(`${project(id)}/personas?${query}`);
  },
  setPersona: (id: string, version: number, agent: string, fields: PersonaFields) =>
    write(`${project(id)}/personas`, { agent, ...fields }, version),
  clearPersona: (id: string, version: number, agent: string) =>
    write(`${project(id)}/personas`, { agent, clear: true }, version),
  configurePersonas: (id: string, version: number, restricted: boolean, editors: string[]) =>
    write(`${project(id)}/personas/permissions`, { restricted, editors }, version),
  mockSettings: (id: string) => request<MockLimits>(`${project(id)}/mock`),
  configureMock: (id: string, version: number, limits: object) => write(`${project(id)}/mock`, limits, version),
  mockStatus: (id: string) => request<{ run: MockStatus | null }>(`${task(id)}/mock`),
  controlMock: (id: string, version: number, change: object) => write(`${task(id)}/mock`, change, version),
  github: (id: string) => request<{ connected: boolean; available: boolean; name: string | null }>(`${project(id)}/github`),
  setGithub: (target: ProjectDetail, connect: boolean) => write(`${project(target.id)}/github`, { connect }, target.version),
  inspections: (id: string, offset = 0) => request<Inspections>(task(id) + '/inspections?offset=' + offset),
  inspect: (target: TaskDetail, params: { inspection?: InspectionInput; exceptionReason?: string; solo?: { reason: string; heads: InspectionInput['heads'] }; step?: 'next'; reviewerId?: string }) =>
    write(task(target.id), params, target.version, 'PATCH'),
  pulls: (id: string) => request<{ pulls: Pulls | null }>(`${task(id)}/pulls`).then((body) => body.pulls),
  setPull: (target: TaskDetail, number: number, link: boolean) => write(`${task(target.id)}/pulls`, { number, link }, target.version),
  me: () => request<{ user: Me }>('/api/v1/me').then((body) => body.user),
  projects: () => request<{ projects: ProjectSummary[] }>('/api/v1/projects').then((body) => body.projects),
  project: (id: string) => request<{ project: ProjectDetail }>(project(id)).then((body) => body.project),
  createProject: (params: { name: string; timeZone: string }) =>
    write<{ project: ProjectSummary }>('/api/v1/projects', params).then((body) => body.project),

  receivedInvitations: () => request<{ invitations: ReceivedInvitation[] }>('/api/v1/invitations').then((body) => body.invitations),
  acceptInvitation: (id: string) => write<{ project: { id: string } }>(`${invitation(id)}/accept`).then((body) => body.project.id),
  declineInvitation: (id: string) => write<object>(`${invitation(id)}/decline`),
  cancelInvitation: (id: string) => write<object>(`${invitation(id)}/cancel`),

  sentInvitations: (projectId: string) =>
    request<{ invitations: SentInvitation[] }>(`${project(projectId)}/invitations`).then((body) => body.invitations),
  invite: (projectId: string, params: { accountId: string; role: GrantableRole }) => write<object>(`${project(projectId)}/invitations`, params),

  addMyAgent: (projectId: string, accountId: string, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/add-my-agent`, {}, version),
  changeRole: (projectId: string, accountId: string, role: GrantableRole, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/role`, { role }, version),
  offerOwnership: (projectId: string, accountId: string, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/transfer`, {}, version),
  removeMember: (projectId: string, accountId: string, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/remove`, {}, version),
  leave: (projectId: string, version: number) => write<object>(`${project(projectId)}/leave`, {}, version),
  deletionImpact: (id: string, offset: number) =>
    request<{ impact: DeletionImpact }>(`${project(id)}/deletion?offset=${offset}`).then((body) => body.impact),
  requestDeletion: (id: string, version: number, name: string, operationId: string) =>
    write(`${project(id)}/deletion`, { name }, version, 'POST', operationId),
  pendingDeletions: () => request<{ projects: PendingDeletion[] }>('/api/v1/me/project-deletions').then((body) => body.projects),
  undoDeletion: (item: PendingDeletion, operationId: string) =>
    write(`${project(item.id)}/deletion/undo`, {}, item.version, 'POST', operationId),
  archive: (projectId: string, version: number) => write<object>(`${project(projectId)}/archive`, {}, version),
  restore: (projectId: string, version: number) => write<object>(`${project(projectId)}/restore`, {}, version),

  tasks: (projectId: string) => request<{ tasks: TaskCard[] }>(`${project(projectId)}/tasks`).then((body) => body.tasks),
  task: (id: string) => request<{ task: TaskDetail }>(task(id)).then((body) => body.task),
  projectDashboard: (projectId: string) => request<{ dashboard: ProjectDashboard }>(`${project(projectId)}/dashboard`).then((body) => body.dashboard),
  projectAgentWork: (projectId: string) => request<{ work: ProjectAgentWork }>(`${project(projectId)}/agent-work`).then((body) => body.work),
  taskAgentWork: (id: string) => request<{ work: TaskAgentWork }>(`${task(id)}/agent-work`).then((body) => body.work),
  createTask: (projectId: string, params: { title: string; parentId?: string }) =>
    write<{ task: TaskDetail }>(`${project(projectId)}/tasks`, params).then((body) => body.task),
  updateTask: (target: { id: string; version: number }, changes: TaskChanges) =>
    write<{ task: TaskDetail }>(task(target.id), changes, target.version, 'PATCH').then((body) => body.task),
  editFlow: (target: TaskDetail, steps: Step[]) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/flow`, { steps }, target.version),
  linkTask: (target: { id: string; version: number }, predecessorId: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/predecessors`, { taskId: predecessorId }, target.version).then((body) => body.task),
  unlinkTask: (target: { id: string; version: number }, predecessorId: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/predecessors/remove`, { taskId: predecessorId }, target.version).then((body) => body.task),
  holdTask: (target: { id: string; version: number }, reason: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/hold`, { reason }, target.version).then((body) => body.task),
  unholdTask: (target: { id: string; version: number }) => write<{ task: TaskDetail }>(`${task(target.id)}/unhold`, {}, target.version).then((body) => body.task),
  deleteTask: (target: { id: string; version: number }) => write<object>(`${task(target.id)}/delete`, {}, target.version),
  requestChange: (taskId: string, changes: RequestableChanges, note: string) =>
    write<{ task: TaskDetail }>(`${task(taskId)}/change-requests`, { changes, note }).then((body) => body.task),
  decideChange: (requestId: string, approve: boolean, note: string) =>
    write<{ task: TaskDetail }>(`/api/v1/change-requests/${encodeURIComponent(requestId)}/${approve ? 'approve' : 'reject'}`, note === '' ? {} : { note }).then((body) => body.task),
  cancelChange: (requestId: string) => write<{ task: TaskDetail }>(`/api/v1/change-requests/${encodeURIComponent(requestId)}/cancel`).then((body) => body.task),
  /** 그림 한 장을 올린다. 내용을 그대로 보내고 이름은 주소에 싣는다. */
  addFile: (taskId: string, file: File) =>
    request<{ task: TaskDetail }>(`${task(taskId)}/files?name=${encodeURIComponent(file.name === '' ? 'image' : file.name)}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': file.type },
      body: file,
    }).then((body) => body.task),
  removeFile: (fileId: string) => write<{ task: TaskDetail }>(`/api/v1/files/${encodeURIComponent(fileId)}/remove`).then((body) => body.task),
  cancelTask: (target: { id: string; version: number }, reason: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/cancel`, { reason }, target.version).then((body) => body.task),
  reopenTask: (target: { id: string; version: number }, reason: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/reopen`, { reason }, target.version).then((body) => body.task),

  /** 내가 책임지는 AI 팀원과 그 서버, 열린 등록 코드. 책임지는 AI가 없으면 빈 목록이다. */
  agents: () => request<{ agents: MyAgent[] }>('/api/v1/agents').then((body) => body.agents),
  /** 서버를 붙이는 일회용 등록 코드를 만든다. 새 서버면 name을, 붙어 있는 서버를 다시 붙이면 deviceId를 준다. */
  createEnrollment: (agentId: string, target: { name: string } | { deviceId: string }) =>
    write<{ enrollment: IssuedEnrollment }>(`/api/v1/agents/${encodeURIComponent(agentId)}/enrollments`, target).then((body) => body.enrollment),
  cancelEnrollment: (enrollmentId: string) => write<object>(`/api/v1/enrollments/${encodeURIComponent(enrollmentId)}/cancel`),
  disconnectDevice: (deviceId: string) => write<object>(`/api/v1/devices/${encodeURIComponent(deviceId)}/disconnect`),

  documents: (projectId: string) => request<{ documents: DocumentList }>(`${project(projectId)}/documents`).then((body) => body.documents),
  commonRules: () => request<{ rules: CommonRuleList }>('/api/v1/common-rules').then((body) => body.rules),
  document: (id: string) => request<{ document: DocumentDetail }>(document(id)).then((body) => body.document),
  documentVersion: (id: string, version: number) => request<{ version: DocumentContent & { version: number; at: string } }>(`${document(id)}/versions/${version}`).then((body) => body.version),
  createDocument: (projectId: string, params: DocumentContent & { kind: DocumentKind }) => write<{ document: DocumentDetail }>(`${project(projectId)}/documents`, params).then((body) => body.document),
  createCommonRule: (params: DocumentContent) => write<{ document: DocumentDetail }>('/api/v1/common-rules', params).then((body) => body.document),
  updateDocument: (target: { id: string; version: number }, params: DocumentContent & { reason: string }) =>
    write<{ document: DocumentDetail }>(document(target.id), params, target.version, 'PATCH').then((body) => body.document),
  retireDocument: (target: { id: string; version: number }) => write<{ document: DocumentDetail }>(`${document(target.id)}/retire`, {}, target.version).then((body) => body.document),
  /** 이전 버전의 내용을 새 버전으로 되살린다. 폐지한 문서면 다시 적용된다. */
  restoreDocument: (target: { id: string; version: number }, version: number) => write<{ document: DocumentDetail }>(`${document(target.id)}/restore`, { version }, target.version).then((body) => body.document),
  documentRequest: (id: string) => request<{ request: DocumentRequestDetail }>(documentRequest(id)).then((body) => body.request),
  approveDocumentRequest: (id: string) => write<{ request: DocumentRequestDetail }>(`${documentRequest(id)}/approve`).then((body) => body.request),
  rejectDocumentRequest: (id: string, note: string) => write<{ request: DocumentRequestDetail }>(`${documentRequest(id)}/reject`, { note }).then((body) => body.request),

  notificationCount: () => request<{ count: number }>('/api/v1/notifications/count').then((body) => body.count),
  notifications: (offset: number) => request<{ count: number; items: TaskNotice[] }>(`/api/v1/notifications?offset=${offset}`),
  readNotification: (id: string) => write<{ read: true }>(`/api/v1/notifications/${encodeURIComponent(id)}/read`),

  decisions: () => request<{ decisions: Decisions }>('/api/v1/decisions').then((body) => body.decisions),
  decision: (id: string) => request<{ decision: DecisionPage }>(decision(id)).then((body) => body.decision),
  answerDecision: (target: { id: string; version: number }, params: { option?: number; text?: string; comment?: string; record?: DocumentContent }) => write<{ decision: DecisionPage }>(`${decision(target.id)}/answer`, params, target.version).then((body) => body.decision),
  deferDecision: (target: DecisionPage, deferred: boolean) => write<{ decision: DecisionPage }>(`${decision(target.id)}/defer`, { deferred }, target.version).then((body) => body.decision),
  clarifyDecision: (target: { id: string; version: number }, text: string) => write<{ decision: DecisionPage }>(`${decision(target.id)}/clarify`, text === '' ? {} : { text }, target.version).then((body) => body.decision),
  /** 위쪽 줄에 보일 개수: 내가 처리할 결정 요청, 문서 변경 요청, 리뷰와 수정 요청의 합. */
  decisionCount: () => request<{ count: number }>('/api/v1/decisions/count').then((body) => body.count),

  logout: () => request<{ redirectTo: string }>('/auth/logout', { method: 'POST' }).then((body) => body.redirectTo),
};
