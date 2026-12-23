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
function write<T>(path: string, params: Record<string, unknown> = {}, expectedVersion = 0): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ update: { operationId: crypto.randomUUID(), expectedVersion }, params }),
  });
}

const project = (id: string) => `/api/v1/projects/${encodeURIComponent(id)}`;
const invitation = (id: string) => `/api/v1/invitations/${encodeURIComponent(id)}`;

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

  logout: () => request<{ redirectTo: string }>('/auth/logout', { method: 'POST' }).then((body) => body.redirectTo),
};
