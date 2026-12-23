/* Mandu API 호출. 쓰기 요청에는 요청 번호와 대상의 예상 버전을 붙인다. */

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export type GrantableRole = Exclude<Role, 'owner'>;

export interface Me {
  id: string;
  displayName: string;
  isInstallAdmin: boolean;
  canCreateProjects: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  timeZone: string;
  role: Role;
  state: 'active' | 'archived';
  version: number;
}

export interface Member {
  id: string;
  displayName: string;
  role: Role;
}

export interface ProjectDetail extends ProjectSummary {
  members: Member[];
}

export interface ReceivedInvitation {
  id: string;
  projectName: string;
  role: GrantableRole;
  invitedBy: string;
  expiresAt: string;
}

export interface SentInvitation {
  id: string;
  role: GrantableRole;
  account: { id: string; displayName: string };
  invitedBy: string;
  expiresAt: string;
}

export type TaskStatus = 'todo' | 'active' | 'review' | 'done' | 'canceled';
export type Priority = 'urgent' | 'high' | 'normal' | 'low';

export interface Person {
  id: string;
  displayName: string;
}

export interface TaskCard {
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
  /** 내가 이 업무를 고치거나 옮길 수 있는지. 서버가 역할과 담당 범위로 판단한다. */
  canEdit: boolean;
  subtasks: { total: number; open: number };
}

export interface TaskDetail extends TaskCard {
  projectId: string;
  goal: string;
  criteria: string;
  statusReason: string | null;
  createdBy: Person | null;
  createdAt: string;
  updatedAt: string;
  parent: { id: string; title: string } | null;
  children: TaskCard[];
  canManage: boolean;
}

/** 수정할 때 보낼 수 있는 항목. 넘긴 것만 바뀐다. */
export interface TaskChanges {
  title?: string;
  goal?: string;
  criteria?: string;
  ownerId?: string | null;
  priority?: Priority;
  start?: string | null;
  due?: string | null;
  reviewRequired?: boolean;
  docsRequired?: boolean;
  status?: Exclude<TaskStatus, 'canceled'>;
  before?: string | null;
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' }, ...init });
  } catch {
    throw new ApiError(0, 'network', 'Network error');
  }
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
function write<T>(path: string, params: object = {}, expectedVersion = 0, method: 'POST' | 'PATCH' = 'POST'): Promise<T> {
  return request<T>(path, {
    method,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ update: { operationId: crypto.randomUUID(), expectedVersion }, params }),
  });
}

const project = (id: string) => `/api/v1/projects/${encodeURIComponent(id)}`;
const invitation = (id: string) => `/api/v1/invitations/${encodeURIComponent(id)}`;
const task = (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}`;

export const api = {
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

  changeRole: (projectId: string, accountId: string, role: GrantableRole, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/role`, { role }, version),
  removeMember: (projectId: string, accountId: string, version: number) =>
    write<object>(`${project(projectId)}/members/${encodeURIComponent(accountId)}/remove`, {}, version),
  leave: (projectId: string, version: number) => write<object>(`${project(projectId)}/leave`, {}, version),
  archive: (projectId: string, version: number) => write<object>(`${project(projectId)}/archive`, {}, version),
  restore: (projectId: string, version: number) => write<object>(`${project(projectId)}/restore`, {}, version),

  tasks: (projectId: string) => request<{ tasks: TaskCard[] }>(`${project(projectId)}/tasks`).then((body) => body.tasks),
  task: (id: string) => request<{ task: TaskDetail }>(task(id)).then((body) => body.task),
  createTask: (projectId: string, params: { title: string; parentId?: string }) =>
    write<{ task: TaskDetail }>(`${project(projectId)}/tasks`, params).then((body) => body.task),
  updateTask: (target: { id: string; version: number }, changes: TaskChanges) =>
    write<{ task: TaskDetail }>(task(target.id), changes, target.version, 'PATCH').then((body) => body.task),
  cancelTask: (target: { id: string; version: number }, reason: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/cancel`, { reason }, target.version).then((body) => body.task),
  reopenTask: (target: { id: string; version: number }, reason: string) =>
    write<{ task: TaskDetail }>(`${task(target.id)}/reopen`, { reason }, target.version).then((body) => body.task),

  logout: () => request<{ redirectTo: string }>('/auth/logout', { method: 'POST' }).then((body) => body.redirectTo),
};
