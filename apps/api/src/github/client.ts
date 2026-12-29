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
  createPulls?: boolean;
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
      const { project, owner, ownerId, installation, repository, name, createPulls } = object(entry);
      check(createPulls === undefined || typeof createPulls === 'boolean');
      check(typeof ownerId === 'string' && /^[1-9][0-9]{0,18}$/.test(ownerId));
      check(typeof project === 'string' && uuid.test(project) && !projects.has(project));
      check(typeof owner === 'string' && uuid.test(owner) && positive(installation) && positive(repository));
      check(typeof name === 'string' && /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(name) && !/\/\.{1,2}$/.test(name));
      projects.add(project);
      return { project, owner, ownerId, installation, repository, name, ...(createPulls && { createPulls }) };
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
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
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
function pull(data: Record<string, unknown>, number: number): Pull {
  const head = object(data.head).sha;
  check(data.number === number);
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

export interface Branches { head: string; base: string }
export const refusals = ['invalid', 'noChanges', 'permission', 'missing', 'rate', 'duplicate'] as const;
export type Refusal = typeof refusals[number];

export class PullRefused extends Error {
  constructor(readonly reason: Refusal) { super('GitHub refused pull creation'); }
}

// 분류할 수 있는 생성 응답만 거절로 취급한다. 응답 본문은 이 함수 밖으로 내보내지 않는다.
async function refusal(response: Response, limited: boolean): Promise<Refusal> {
  const data = object(await bounded(response));
  check(typeof data.message === 'string' && data.message.length > 0);
  const messages = [data.message];
  if (Array.isArray(data.errors)) for (const item of data.errors) {
    if (typeof item === 'string') messages.push(item);
    else if (typeof item?.message === 'string') messages.push(item.message);
    if (item?.code === 'already_exists') messages.push('already exists');
  }
  if (response.status === 429 || (response.status === 403 && (limited || /rate limit/i.test(data.message)))) return 'rate';
  if (response.status === 403) return 'permission';
  if (response.status === 404) return 'missing';
  if (messages.some((text) => /already exists/i.test(text))) return 'duplicate';
  if (messages.some((text) => /no commits between/i.test(text))) return 'noChanges';
  return 'invalid';
}

export interface MatchedPull { number: number; sha: string }

export function validBranch(name: string) {
  return name.length <= 200 && !name.includes('..') && !name.startsWith('refs/') &&
    name.split('/').every((part) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) && !/\.lock$|\.$/i.test(part));
}

// 쓰기 승인과 읽기 결과의 수명을 분리한다. 쓰기 실패로 상태 조회를 중단하지 않는다.
export class Repository {
  readonly proof: string;
  private writeAllowed = false;
  private defaultRef: string | undefined;
  get defaultBranch() { return this.verified ? this.defaultRef : undefined; }
  get canCreate() { return this.approval.createPulls === true && this.writeAllowed && !!this.defaultBranch; }
  // 설치 전체의 권한 회수와 특정 저장소의 확인 실패를 구분한다.
  private localEpoch = 0;
  // undefined는 서버 시작 후 아직 확인 전, null은 해당 저장소의 승인 불일치다.
  private verifiedInstallation: number | null | undefined;
  get epoch() { return this.budget.epoch + this.localEpoch; }
  get verified() { return this.verifiedInstallation === this.budget.epoch; }

  get canPreview() { return this.verified || (this.verifiedInstallation === undefined && this.budget.epoch === 0); }

  private checkIdentity(data: Record<string, unknown>) {
    if (data.id !== this.approval.repository || data.full_name !== this.approval.name) {
      this.verifiedInstallation = null;
      this.localEpoch++;
      throw new Error('GitHub repository mismatch');
    }
  }

  constructor(private settings: Settings, readonly approval: Approval, private send: typeof fetch = fetch,
    private budget = { retryAt: 0, failures: 0, epoch: 0, writes: { retryAt: 0, failures: 0 } }) {
    const { project, owner, installation, repository, name } = approval;
    this.proof = createHash('sha256').update(JSON.stringify([settings.appId, project, owner, approval.ownerId, installation, repository, name])).digest('hex');
  }

  private async request<T>(path: string, token: string, parse: (data: Record<string, unknown>) => T, cached?: Cached<T>, body?: object, mode: 'read' | 'list' | 'write' = 'read'): Promise<Cached<T>> {
    const limit = mode === 'write' ? this.budget.writes : this.budget;
    check(Date.now() >= this.budget.retryAt && Date.now() >= limit.retryAt);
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
      const limited = response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0';
      const creation = mode === 'write' && path === '/repos/' + this.approval.name + '/pulls';
      const approval = mode === 'read' && (!!body || path === '/repos/' + this.approval.name);
      if (mode !== 'write') {
        if (response.status === 401 || (response.status === 403 && !limited) || (body && response.status === 404)) {
          this.budget.epoch++;
        } else if (approval && [404, 422].includes(response.status)) {
          this.verifiedInstallation = null;
        }
      } else if ([401,403,404].includes(response.status)) {
        this.writeAllowed = false;
      }
      const reason = creation && [403,404,422,429].includes(response.status) ? await refusal(response, limited).catch(() => null) : null;
      if (response.status === 429 || (response.status === 403 && (mode !== 'write' || limited || reason === 'rate'))) {
        const seconds = Number(response.headers.get('retry-after'));
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        const wait = Math.min(3600, 120 * 2 ** limit.failures++);
        limit.retryAt = Math.max(limit.retryAt, Date.now() + wait * 1000);
        if (positive(seconds)) limit.retryAt = Math.max(limit.retryAt, Date.now() + seconds * 1000);
        if (positive(reset)) limit.retryAt = Math.max(limit.retryAt, reset * 1000);
      }
      if (reason) throw new PullRefused(reason);
      if (response.status === 304 && cached?.tag) return cached;
      check(response.status === (body ? 201 : 200));
      const data = await bounded(response);
      try {
        return { tag: response.headers.get('etag'), value: parse(mode === 'list' ? { list: data } : object(data)) };
      } catch (error) {
        if (approval) this.verifiedInstallation = null;
        throw error;
      }
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  async authorize(valid?: () => Promise<boolean>) {
    // 만두의 편집 권한이나 버전이 바뀌어 중단된 요청은 다른 프로젝트에 영향을 주지 않는다.
    const epoch = this.epoch;
    const failed = (): never => {
      if (this.epoch === epoch) this.localEpoch++;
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
    check(this.epoch === epoch);
    const { value: branch } = await this.request('/repos/' + name, token, (data) => {
      this.checkIdentity(data);
      return typeof data.default_branch === 'string' && validBranch(data.default_branch) ? data.default_branch : undefined;
    }).catch(failed);
    let write = false;
    if (this.approval.createPulls && branch && (!valid || await valid())) {
      // 설치에 승인된 권한은 앱 인증으로 조회한다. 상태 조회에 쓰기 토큰을 발급하지 않는다.
      write = await this.request('/app/installations/' + installation, jwt(this.settings), (data) =>
        data.id === installation && data.app_id === this.settings.appId && !data.suspended_at &&
        object(data.permissions).pull_requests === 'write', undefined, undefined, 'write')
        .then((result) => result.value, () => false);
    }
    check(this.epoch === epoch);
    this.verifiedInstallation = this.budget.epoch;
    this.defaultRef = branch;
    this.writeAllowed = write;
    return { token, epoch, branch };
  }

  private matchingPull(data: Record<string, unknown>, refs: Branches, state: 'open' | 'closed'): MatchedPull {
    const head = object(data.head);
    const base = object(data.base);
    this.checkIdentity(object(head.repo));
    this.checkIdentity(object(base.repo));
    check(head.ref === refs.head && base.ref === refs.base && data.state === state);
    check(positive(data.number) && data.number <= 2147483647 && typeof head.sha === 'string' && /^[0-9a-f]{40}$/.test(head.sha));
    return { number: data.number, sha: head.sha };
  }

  async findOpen(auth: { token: string; epoch: number; branch?: string | undefined }, refs: Branches, recheck = false) {
    check(this.verified && auth.epoch === this.epoch && (recheck || auth.branch === refs.base) && validBranch(refs.base) && validBranch(refs.head) && refs.head !== refs.base);
    const { name } = this.approval;
    const query = new URLSearchParams({ state: 'open', head: name.split('/')[0] + ':' + refs.head, base: refs.base, per_page: '2' });
    const { value } = await this.request('/repos/' + name + '/pulls?' + query, auth.token, ({ list }) => {
      check(Array.isArray(list) && list.length <= 1);
      return list.length ? this.matchingPull(object(list[0]), refs, 'open') : null;
    }, undefined, undefined, 'list');
    check(this.verified && auth.epoch === this.epoch);
    return value;
  }

  async hasAnyPull(auth: { token: string; epoch: number }, refs: Branches) {
    const { name } = this.approval;
    check(this.verified && auth.epoch === this.epoch);
    const query = new URLSearchParams({ state: 'all', head: name.split('/')[0] + ':' + refs.head, base: refs.base, per_page: '1' });
    const { value } = await this.request('/repos/' + name + '/pulls?' + query, auth.token, ({ list }) => {
      check(Array.isArray(list));
      return list.length > 0;
    }, undefined, undefined, 'list');
    check(this.verified && auth.epoch === this.epoch);
    return value;
  }

  // 이전에 같은 이름을 쓴 PR을 새 요청에 연결하지 않는다. 후보가 둘 이상이면 추정하지 않는다.
  async recentClosed(auth: { token: string; epoch: number }, refs: Branches, requestedAt: string) {
    const { name } = this.approval;
    check(this.verified && auth.epoch === this.epoch);
    const query = new URLSearchParams({ state: 'closed', head: name.split('/')[0] + ':' + refs.head,
      base: refs.base, sort: 'created', direction: 'desc', per_page: '2' });
    const { value } = await this.request('/repos/' + name + '/pulls?' + query, auth.token, ({ list }) => {
      check(Array.isArray(list) && list.length <= 2);
      const recent = list.map(object).filter((item) => {
        check(typeof item.created_at === 'string' && Number.isFinite(Date.parse(item.created_at)));
        return Date.parse(item.created_at) >= Math.floor(Date.parse(requestedAt) / 1000) * 1000;
      });
      return recent.length === 1 ? this.matchingPull(recent[0]!, refs, 'closed') : null;
    }, undefined, undefined, 'list');
    check(this.verified && auth.epoch === this.epoch);
    return value;
  }

  async confirmClosed(auth: { token: string; epoch: number }, refs: Branches, number: number) {
    check(this.verified && auth.epoch === this.epoch && positive(number));
    const { value } = await this.request('/repos/' + this.approval.name + '/pulls/' + number, auth.token, (data) => {
      check(data.number === number);
      return this.matchingPull(data, refs, 'closed');
    });
    check(this.verified && auth.epoch === this.epoch);
    return value;
  }

  async createPull(epoch: number, input: Branches & { title: string; body: string }, reserve: () => Promise<boolean>) {
    const { repository, installation, name } = this.approval;
    const allowed = () => this.canCreate && this.epoch === epoch && this.defaultBranch === input.base;
    check(allowed() && validBranch(input.head) && input.head !== input.base);
    const { value: token } = await this.request('/app/installations/' + installation + '/access_tokens', jwt(this.settings), (data) => {
      const rights = object(data.permissions);
      check(rights.pull_requests === 'write' && Object.entries(rights).every(([key, value]) =>
        key === 'pull_requests' || (key === 'metadata' && value === 'read')));
      check(Array.isArray(data.repositories) && data.repositories.length === 1);
      this.checkIdentity(object(data.repositories[0]));
      check(typeof data.token === 'string' && data.token.length > 0);
      return data.token;
    }, undefined, { repository_ids: [repository], permissions: { pull_requests: 'write' } }, 'write');
    check(allowed());
    if (!await reserve()) return null;
    check(allowed());
    const { head, base, title, body } = input;
    const { value } = await this.request('/repos/' + name + '/pulls', token, (data) => this.matchingPull(data, input, 'open'),
      undefined, { head, base, title, body }, 'write');
    return value;
  }

  async read(auth: { token: string; epoch: number }, number: number, previous?: Reading, valid?: () => Promise<boolean>,
    observed?: (head: string) => Promise<void>): Promise<Reading> {
    const { token, epoch } = auth;
    const verify = async () => check((!valid || await valid()) && this.epoch === epoch);
    if (previous?.epoch !== epoch) previous = undefined;
    await verify();
    check(positive(number) && number <= 2147483647);
    const path = '/repos/' + this.approval.name;
    const pr = await this.request(path + '/pulls/' + number, token, (data) => {
      this.checkIdentity(object(object(data.base).repo));
      return pull(data, number);
    }, previous?.pr);
    const head = pr.value.head;
    const same = previous?.pr.value.head === head ? previous : undefined;
    const commit = path + '/commits/' + head;
    await verify();
    // 검사 조회가 실패해도 승인 범위 안에서 이미 확인한 변경은 무효 처리에 사용한다.
    if (observed) {
      await observed(head);
      await verify();
    }
    const checks = await this.request(commit + '/check-runs?filter=latest&per_page=100', token, (data) => runs(data, head), same?.checks);
    await verify();
    const state = await this.request(commit + '/status?per_page=1', token, (data) => statuses(data, head), same?.statuses);
    check(this.epoch === epoch);
    if (Date.now() >= this.budget.retryAt) this.budget.failures = 0;
    return { epoch, pr, checks, statuses: state, result: combine(checks.value, state.value), at: Date.now() };
  }
}
