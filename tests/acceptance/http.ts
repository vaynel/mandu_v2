import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type APIResponse, expect, request } from '@playwright/test';
import { parseMessage } from '@mandu/contracts';
import { createPool, type Pool } from '@mandu/db';
import { apiUrl, issuerUrl, migratorDb, testUserPassword } from './env.js';

/* API를 거치는 시험이 함께 쓰는 도우미. 시험용 Keycloak에서 실제 로그인 절차를 밟는다. */

export interface LoggedIn {
  context: APIRequestContext;
  /** 화면과 API에서 쓰는 계정 코드(외부 참조). */
  me: { id: string; displayName: string };
  /** DB 내부 번호. 시험 자료를 넣을 때만 쓴다. */
  userId: string;
}

export interface Harness {
  /** 테이블을 소유한 계정의 연결. 시험 자료 준비와 확인에만 쓴다. */
  owner: Pool;
  newContext(): Promise<APIRequestContext>;
  authenticate(context: APIRequestContext, username: string, returnTo?: string): Promise<string>;
  login(username: string): Promise<LoggedIn>;
  dispose(): Promise<void>;
}

function loginFormAction(html: string): string {
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (action === undefined) throw new Error('Keycloak 로그인 화면에서 제출 주소를 찾지 못함');
  return action.replaceAll('&amp;', '&');
}

export function createHarness(): Harness {
  const owner = createPool({ ...migratorDb, max: 2 });
  const contexts: APIRequestContext[] = [];

  async function newContext(): Promise<APIRequestContext> {
    const context = await request.newContext({ baseURL: apiUrl });
    contexts.push(context);
    return context;
  }

  /** 로그인 화면까지 가서 계정 정보를 제출하고, Keycloak이 돌려보내는 콜백 주소를 받는다. 콜백은 아직 부르지 않는다. */
  async function authenticate(context: APIRequestContext, username: string, returnTo?: string): Promise<string> {
    const loginPage = await context.get('/auth/login', { params: returnTo === undefined ? {} : { returnTo } });
    expect(loginPage.url()).toContain(`${issuerUrl}/protocol/openid-connect/auth`);
    const submitted = await context.post(loginFormAction(await loginPage.text()), {
      form: { username, password: testUserPassword, credentialId: '' },
      maxRedirects: 0,
    });
    expect(submitted.status(), await submitted.text()).toBe(302);
    const callback = submitted.headers().location!;
    expect(callback).toContain(`${apiUrl}/auth/callback?`);
    return callback;
  }

  async function login(username: string): Promise<LoggedIn> {
    const context = await newContext();
    const callback = await authenticate(context, username);
    const landed = await context.get(callback, { maxRedirects: 0 });
    expect(landed.status()).toBe(302);
    expect(landed.headers().location).toBe('/');

    const response = await context.get('/api/v1/me');
    expect(response.status()).toBe(200);
    const me = (await response.json()).user as { id: string; displayName: string };
    const { rows } = await owner.query<{ id: string }>('select id from mandu.users where public_id = $1', [me.id]);
    return { context, me, userId: rows[0]!.id };
  }

  async function dispose(): Promise<void> {
    await Promise.all(contexts.map((context) => context.dispose()));
    await owner.end();
  }

  return { owner, newContext, authenticate, login, dispose };
}

export async function expectError(response: APIResponse, status: number, code: string): Promise<void> {
  expect(response.status(), await response.text()).toBe(status);
  // 오류 본문도 공유 계약의 오류 형식이어야 한다.
  expect(parseMessage(await response.json())).toMatchObject({ kind: 'error', code });
}

export interface WriteOptions {
  /** 대상의 현재 버전. 새로 만드는 요청은 0. */
  expectedVersion?: number;
  /** 재전송을 시험할 때 같은 번호를 넘긴다. */
  operationId?: string;
}

/** 상태를 바꾸는 요청. Mandu 화면에서 보낸 것처럼 출처를 싣고, 요청 번호와 예상 버전을 붙인다. */
export function write(context: APIRequestContext, path: string, params: Record<string, unknown> = {}, options: WriteOptions = {}): Promise<APIResponse> {
  return context.post(path, {
    headers: { origin: apiUrl },
    data: { update: { operationId: options.operationId ?? randomUUID(), expectedVersion: options.expectedVersion ?? 0 }, params },
  });
}

export interface ProjectDetail {
  id: string;
  name: string;
  timeZone: string;
  role: string;
  state: string;
  version: number;
  members: Array<{ id: string; displayName: string; role: string }>;
}

export async function projectDetail(context: APIRequestContext, projectId: string): Promise<ProjectDetail> {
  const response = await context.get(`/api/v1/projects/${projectId}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).project as ProjectDetail;
}

export async function projectIds(context: APIRequestContext): Promise<string[]> {
  const response = await context.get('/api/v1/projects');
  expect(response.status()).toBe(200);
  return ((await response.json()).projects as Array<{ id: string }>).map((project) => project.id);
}
