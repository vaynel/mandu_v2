import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { apiUrl } from './env.js';
import { createHarness, expectError, type Harness, projectDetail, projectIds, write } from './http.js';

/* 프로젝트 만들기. 설치 운영자가 허용한 계정만 만들 수 있고, 만든 사람이 첫 소유자가 된다. */

let harness: Harness;

test.beforeAll(() => {
  harness = createHarness();
});

test.afterAll(async () => {
  await harness.dispose();
});

/** 운영자가 이 계정에 프로젝트 생성을 허용한 상태로 만든다. */
async function allowCreating(userId: string): Promise<void> {
  await harness.owner.query('update mandu.users set can_create_projects = true where id = $1', [userId]);
}

const name = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

test('생성이 허용되지 않은 계정은 프로젝트를 만들 수 없다', async () => {
  // 다른 시험이 권한을 주거나 초대하지 않는 계정으로 확인한다.
  const frank = await harness.login('frank');
  const projectName = name('몰래 만든 프로젝트');

  await expectError(await write(frank.context, '/api/v1/projects', { name: projectName, timeZone: 'Asia/Seoul' }), 403, 'forbidden');
  expect(await projectIds(frank.context)).toEqual([]);
  expect((await harness.owner.query('select 1 from mandu.projects where name = $1', [projectName])).rows).toEqual([]);
});

test('허용된 계정이 만들면 첫 소유자가 되고 목록과 상세에 보인다', async () => {
  const alice = await harness.login('alice');
  await allowCreating(alice.userId);
  const projectName = name('주문 서비스');

  const response = await write(alice.context, '/api/v1/projects', { name: `  ${projectName}  `, timeZone: 'Asia/Seoul' });
  expect(response.status(), await response.text()).toBe(201);
  const created = (await response.json()).project as { id: string; name: string; role: string; timeZone: string };
  expect(created).toMatchObject({ name: projectName, role: 'owner', timeZone: 'Asia/Seoul' });

  expect(await projectIds(alice.context)).toContain(created.id);
  const detail = await projectDetail(alice.context, created.id);
  expect(detail).toMatchObject({ name: projectName, role: 'owner', state: 'active', version: 1 });
  expect(detail.members).toEqual([{ id: alice.me.id, displayName: '앨리스 시험', role: 'owner', kind: 'human', managedBy: null }]);

  // 다른 사람에게는 보이지 않는다.
  const bob = await harness.login('bob');
  expect(await projectIds(bob.context)).not.toContain(created.id);
});

test('같은 요청 번호를 다시 보내면 프로젝트는 한 개만 생기고, 내용이 다르면 충돌로 거절한다', async () => {
  const alice = await harness.login('alice');
  await allowCreating(alice.userId);
  const operationId = randomUUID();
  const params = { name: name('재전송 시험'), timeZone: 'Asia/Seoul' };

  const first = await write(alice.context, '/api/v1/projects', params, { operationId });
  const again = await write(alice.context, '/api/v1/projects', params, { operationId });
  expect(first.status()).toBe(201);
  expect(again.status()).toBe(201);
  expect((await again.json()).project.id).toBe((await first.json()).project.id);

  const { rows } = await harness.owner.query('select 1 from mandu.projects where name = $1', [params.name]);
  expect(rows).toHaveLength(1);

  const different = await write(alice.context, '/api/v1/projects', { ...params, name: name('다른 내용') }, { operationId });
  await expectError(different, 409, 'operation_conflict');
});

test('같은 요청 번호를 동시에 보내도 프로젝트는 한 개만 생긴다', async () => {
  const alice = await harness.login('alice');
  await allowCreating(alice.userId);
  const operationId = randomUUID();
  const params = { name: name('동시 요청'), timeZone: 'Asia/Seoul' };

  const responses = await Promise.all(Array.from({ length: 5 }, () => write(alice.context, '/api/v1/projects', params, { operationId })));
  expect(responses.map((response) => response.status())).toEqual([201, 201, 201, 201, 201]);
  const ids = new Set(await Promise.all(responses.map(async (response) => (await response.json()).project.id as string)));
  expect(ids.size).toBe(1);
  const { rows } = await harness.owner.query('select 1 from mandu.projects where name = $1', [params.name]);
  expect(rows).toHaveLength(1);
});

test('다른 사람의 요청 번호를 써도 그 사람의 결과를 받을 수 없다', async () => {
  const alice = await harness.login('alice');
  const bob = await harness.login('bob');
  await allowCreating(alice.userId);
  await allowCreating(bob.userId);
  const operationId = randomUUID();

  const mine = await write(alice.context, '/api/v1/projects', { name: name('앨리스 것'), timeZone: 'Asia/Seoul' }, { operationId });
  const theirs = await write(bob.context, '/api/v1/projects', { name: name('밥 것'), timeZone: 'Asia/Seoul' }, { operationId });
  expect(mine.status()).toBe(201);
  expect(theirs.status()).toBe(201);
  expect((await theirs.json()).project.id).not.toBe((await mine.json()).project.id);
});

test('이름이 비었거나 없는 시간대이거나 형식이 다르면 만들지 않는다', async () => {
  const alice = await harness.login('alice');
  await allowCreating(alice.userId);

  const bad: Array<Record<string, unknown>> = [
    { name: '   ', timeZone: 'Asia/Seoul' },
    { name: 'x'.repeat(121), timeZone: 'Asia/Seoul' },
    { name: name('시간대 오류'), timeZone: 'Mars/Olympus' },
    { name: name('시간대 누락') },
    { name: name('모르는 값'), timeZone: 'Asia/Seoul', ownerId: randomUUID() },
  ];
  for (const params of bad) {
    await expectError(await write(alice.context, '/api/v1/projects', params), 400, 'invalid_request');
  }
  // 요청 번호나 예상 버전이 없거나, 새로 만드는데 예상 버전이 0이 아니어도 거절한다.
  const headers = { origin: apiUrl };
  const params = { name: name('번호 없음'), timeZone: 'Asia/Seoul' };
  await expectError(await alice.context.post('/api/v1/projects', { headers, data: { params } }), 400, 'invalid_request');
  await expectError(await write(alice.context, '/api/v1/projects', params, { expectedVersion: 1 }), 400, 'invalid_request');
});

test('로그인하지 않았거나 다른 사이트에서 보낸 요청으로는 만들 수 없다', async () => {
  const anonymous = await harness.newContext();
  await expectError(await write(anonymous, '/api/v1/projects', { name: name('익명'), timeZone: 'Asia/Seoul' }), 401, 'unauthenticated');

  const alice = await harness.login('alice');
  await allowCreating(alice.userId);
  const crossSite = await alice.context.post('/api/v1/projects', {
    headers: { origin: 'https://evil.example' },
    data: { update: { operationId: randomUUID(), expectedVersion: 0 }, params: { name: name('다른 사이트'), timeZone: 'Asia/Seoul' } },
  });
  await expectError(crossSite, 403, 'forbidden');
});

test('글자로 저장할 수 없는 값이 들어오면 서버 오류가 아니라 요청 오류로 거절한다', async () => {
  const alice = await harness.login('alice');
  await allowCreating(alice.userId);
  await expectError(await write(alice.context, '/api/v1/projects', { name: `끊긴\u0000이름 ${randomUUID().slice(0, 8)}`, timeZone: 'Asia/Seoul' }), 400, 'invalid_request');
});
