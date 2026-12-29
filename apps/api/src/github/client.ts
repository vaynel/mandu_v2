import { createHash, createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat as fileStat } from 'node:fs/promises';
import { isAbsolute, dirname, sep } from 'node:path';
import { UUID } from '../operations.js';

export interface Approval {
  project: string;
  owner: string;
  ownerId: string;
  installation: number;
  repository: number;
  name: string;
}

export interface Settings {
  appId: number;
  key: KeyObject;
  approvals: Approval[];
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('GitHub verification failed');
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function object(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

async function privateText(path: string, webDir?: string) {
  check(isAbsolute(path) && await realpath(path) === path);
  const parent = await fileStat(dirname(path));
  check(parent.uid === process.getuid?.() && (parent.mode & 0o077) === 0);
  if (webDir) check(!path.startsWith(await realpath(webDir) + sep));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0 && stat.size <= 65536);
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

export async function githubSettings(path: string | undefined, webDir?: string): Promise<Settings | undefined> {
  if (!path) return undefined;
  try {
    const { appId, keyFile, approvals } = object(JSON.parse(await privateText(path, webDir)));
    check(positive(appId) && typeof keyFile === 'string' && Array.isArray(approvals));
    const key = createPrivateKey(await privateText(keyFile, webDir));
    check(key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048);
    const projects = new Set<string>();
    const uuid = new RegExp(UUID);
    return { appId, key, approvals: approvals.map((entry): Approval => {
      const { project, owner, ownerId, installation, repository, name } = object(entry);
      check(typeof ownerId === 'string' && /^[1-9][0-9]{0,18}$/.test(ownerId));
      check(typeof project === 'string' && uuid.test(project) && !projects.has(project));
      check(typeof owner === 'string' && uuid.test(owner) && positive(installation) && positive(repository));
      check(typeof name === 'string' && /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(name) && !/\/\.{1,2}$/.test(name));
      projects.add(project);
      return { project, owner, ownerId, installation, repository, name };
    }) };
  } catch {
    // 파일 경로, 키와 파서의 오류에는 설정 일부가 들어갈 수 있다.
    throw new Error('Invalid GitHub server configuration');
  }
}

const permissions = { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' };
const json64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function jwt(settings: Settings) {
  const now = Math.floor(Date.now() / 1000);
  const message = json64({ alg: 'RS256', typ: 'JWT' }) + '.' + json64({ iat: now - 60, exp: now + 540, iss: String(settings.appId) });
  return message + '.' + sign('RSA-SHA256', Buffer.from(message), settings.key).toString('base64url');
}

async function bounded(response: Response) {
  const max = 2 * 1024 * 1024;
  check(response.body && Number(response.headers.get('content-length') ?? 0) <= max);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    check(size <= max);
    chunks.push(chunk);
  }
  return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

export type Checks = 'none' | 'pending' | 'success' | 'failure';
const combine = (a: Checks, b: Checks): Checks => {
  const order: Checks[] = ['none', 'success', 'pending', 'failure'];
  return order[Math.max(order.indexOf(a), order.indexOf(b))]!;
};

function runs(data: Record<string, unknown>, sha: string): Checks {
  const list = data.check_runs;
  // 일부만 도착한 검사를 통과로 요약하지 않는다.
  check(Array.isArray(list) && list.length === data.total_count);
  let result: Checks = 'none';
  for (const item of list) {
    const { head_sha, status, conclusion } = object(item);
    check(head_sha === sha && typeof status === 'string');
    if (status !== 'completed') result = combine(result, 'pending');
    else if (conclusion !== 'neutral' && conclusion !== 'skipped') result = combine(result, conclusion === 'success' ? 'success' : 'failure');
  }
  return result;
}

function statuses(data: Record<string, unknown>, sha: string): Checks {
  check(data.sha === sha && (data.total_count === 0 || positive(data.total_count)));
  if (data.total_count === 0) return 'none';
  check(data.state === 'success' || data.state === 'failure' || data.state === 'pending');
  return data.state;
}

interface Pull {
  title: string;
  state: 'open' | 'draft' | 'closed' | 'merged';
  head: string;
}
function pull(data: Record<string, unknown>, number: number, approval: Approval): Pull {
  const repo = object(object(data.base).repo);
  const head = object(data.head).sha;
  check(repo.id === approval.repository && repo.full_name === approval.name && data.number === number);
  check(typeof head === 'string' && /^[0-9a-f]{40}$/.test(head));
  check(typeof data.title === 'string' && data.title.length <= 1024 && typeof data.merged === 'boolean');
  check(data.state === 'open' || data.state === 'closed');
  return { head, title: data.title, state: data.merged ? 'merged' : data.state === 'closed' ? 'closed' : data.draft === true ? 'draft' : 'open' };
}

interface Cached<T> { tag: string | null; value: T }
export interface Reading {
  epoch: number;
  pr: Cached<Pull>;
  checks: Cached<Checks>;
  statuses: Cached<Checks>;
  result: Checks;
  at: number;
}

// 한 프로젝트의 승인 범위. 인증용 토큰 발급만 POST이고 저장소 요청은 GET뿐이다.
export class Repository {
  readonly proof: string;
  // 같은 설치를 쓰는 프로젝트의 요청 제한과 인증 실패를 함께 적용한다.
  get epoch() { return this.budget.epoch; }

  constructor(private settings: Settings, readonly approval: Approval, private send: typeof fetch = fetch,
    private budget = { retryAt: 0, failures: 0, epoch: 0 }) {
    const { project, owner, installation, repository, name } = approval;
    this.proof = createHash('sha256').update(JSON.stringify([settings.appId, project, owner, approval.ownerId, installation, repository, name])).digest('hex');
  }

  private async request<T>(path: string, token: string, parse: (data: Record<string, unknown>) => T, cached?: Cached<T>, body?: object): Promise<Cached<T>> {
    check(Date.now() >= this.budget.retryAt);
    const response = await this.send('https://api.github.com' + path, {
      redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: {
        authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'user-agent': 'Mandu',
        ...(cached?.tag ? { 'if-none-match': cached.tag } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : { method: 'GET' }),
    });
    try {
      if (response.status === 401 || response.status === 403) this.budget.epoch++;
      if (response.status === 429 || response.status === 403) {
        const seconds = Number(response.headers.get('retry-after'));
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        this.budget.retryAt = Date.now() + Math.min(3600, 120 * 2 ** this.budget.failures++) * 1000;
        if (positive(seconds)) this.budget.retryAt = Math.max(this.budget.retryAt, Date.now() + seconds * 1000);
        if (positive(reset)) this.budget.retryAt = Math.max(this.budget.retryAt, reset * 1000);
      }
      if (response.status === 304 && cached?.tag) return cached;
      check(response.status === (body ? 201 : 200));
      return { tag: response.headers.get('etag'), value: parse(await bounded(response)) };
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  async authorize(valid?: () => Promise<boolean>) {
    // 만두의 편집 권한이나 버전이 바뀌어 중단된 요청은 다른 프로젝트에 영향을 주지 않는다.
    const failed = (): never => {
      this.budget.epoch++;
      throw new Error('GitHub authorization failed');
    };
    if (valid) check(await valid());
    const { installation, repository, name } = this.approval;
    const { value: token } = await this.request('/app/installations/' + installation + '/access_tokens', jwt(this.settings), (data) => {
      const rights = object(data.permissions);
      check(Object.values(rights).every((value) => value === 'read'));
      check(Object.keys(permissions).every((key) => rights[key] === 'read'));
      check(typeof data.token === 'string' && data.token.length > 0);
      return data.token;
    }, undefined, { repository_ids: [repository], permissions }).catch(failed);
    if (valid) check(await valid());
    await this.request('/repos/' + name, token, (data) => check(data.id === repository && data.full_name === name)).catch(failed);
    return { token, epoch: this.epoch };
  }

  async read(auth: { token: string; epoch: number }, number: number, previous?: Reading, valid?: () => Promise<boolean>): Promise<Reading> {
    const { token, epoch } = auth;
    const verify = async () => check((!valid || await valid()) && this.epoch === epoch);
    if (previous?.epoch !== epoch) previous = undefined;
    await verify();
    check(positive(number) && number <= 2147483647);
    const path = '/repos/' + this.approval.name;
    const pr = await this.request(path + '/pulls/' + number, token, (data) => pull(data, number, this.approval), previous?.pr);
    const head = pr.value.head;
    const same = previous?.pr.value.head === head ? previous : undefined;
    const commit = path + '/commits/' + head;
    await verify();
    const checks = await this.request(commit + '/check-runs?filter=latest&per_page=100', token, (data) => runs(data, head), same?.checks);
    await verify();
    const state = await this.request(commit + '/status?per_page=1', token, (data) => statuses(data, head), same?.statuses);
    this.budget.failures = 0;
    check(this.epoch === epoch);
    return { epoch, pr, checks, statuses: state, result: combine(checks.value, state.value), at: Date.now() };
  }
}
