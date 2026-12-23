import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { assertAppRole, createPool, type Pool, ScopeError, signIn, withScope } from '@mandu/db';
import { appDb, migratorDb } from './env.js';

/* 프로젝트 접근 분리.
   같은 DB 연결을 여러 사용자가 차례로 쓰더라도 앞선 사용자의 자료가 보이면 안 된다.
   앱 계정(mandu_app)으로 조회하고, 시험 자료는 테이블을 소유한 마이그레이션 계정으로 넣는다. */

interface Fixture {
  alice: string;
  bob: string;
  carol: string;
  aliceProject: { id: string; publicId: string; name: string };
  bobProject: { id: string; publicId: string; name: string };
}

let owner: Pool;
/** 연결을 하나만 두어 모든 요청이 같은 DB 연결을 재사용하게 한다. */
let app: Pool;

test.beforeAll(async () => {
  owner = createPool({ ...migratorDb, max: 2 });
  app = createPool({ ...appDb, max: 1 });
});

test.afterAll(async () => {
  await app.end();
  await owner.end();
});

async function addUser(label: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    'insert into mandu.users (issuer, subject, display_name) values ($1, $2, $3) returning id',
    ['https://login.test/realms/mandu', randomUUID(), label],
  );
  return rows[0]!.id;
}

async function addProject(name: string, ownerId: string, members: Record<string, string> = {}) {
  const client = await owner.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string; public_id: string }>(
      "insert into mandu.projects (name, time_zone, owner_id) values ($1, 'Asia/Seoul', $2) returning id, public_id",
      [name, ownerId],
    );
    const project = rows[0]!;
    await client.query("insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'owner')", [project.id, ownerId]);
    for (const [userId, role] of Object.entries(members)) {
      await client.query('insert into mandu.memberships (project_id, user_id, role) values ($1, $2, $3)', [project.id, userId, role]);
    }
    await client.query('commit');
    return { id: project.id, publicId: project.public_id, name };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** 시험마다 서로 겹치지 않는 두 프로젝트를 만든다. 캐럴은 앨리스 프로젝트의 구성원이다. */
async function seed(): Promise<Fixture> {
  const tag = randomUUID().slice(0, 8);
  const alice = await addUser(`앨리스 ${tag}`);
  const bob = await addUser(`밥 ${tag}`);
  const carol = await addUser(`캐럴 ${tag}`);
  const aliceProject = await addProject(`주문 서비스 ${tag}`, alice, { [carol]: 'member' });
  const bobProject = await addProject(`정산 서비스 ${tag}`, bob);
  return { alice, bob, carol, aliceProject, bobProject };
}

async function projectNames(userId: string): Promise<string[]> {
  return withScope(app, { userId }, async (tx) => {
    const { rows } = await tx.query<{ name: string }>('select name from mandu.projects order by name');
    return rows.map((row) => row.name);
  });
}

async function backendPid(userId: string): Promise<number> {
  return withScope(app, { userId }, async (tx) => (await tx.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid);
}

test('같은 연결을 차례로 쓰는 두 사용자는 각자 참여한 프로젝트만 본다', async () => {
  const f = await seed();

  expect(await projectNames(f.alice)).toEqual([f.aliceProject.name]);
  expect(await projectNames(f.bob)).toEqual([f.bobProject.name]);
  expect(await projectNames(f.alice)).toEqual([f.aliceProject.name]);

  // 실제로 같은 연결이 재사용됐는지 확인한다.
  expect(await backendPid(f.alice)).toBe(await backendPid(f.bob));
});

test('사용자 범위 없이 조회하면 아무 자료도 보이지 않는다', async () => {
  const f = await seed();
  await projectNames(f.alice);

  for (const table of ['mandu.projects', 'mandu.memberships', 'mandu.users']) {
    const { rows } = await app.query(`select 1 from ${table}`);
    expect(rows, table).toEqual([]);
  }
});

test('앞선 요청의 범위는 트랜잭션이 끝나면 연결에 남지 않는다', async () => {
  const f = await seed();
  await withScope(app, { userId: f.alice, project: f.aliceProject.publicId }, async (tx) => {
    await tx.query('select 1');
  });
  await expect(
    withScope(app, { userId: f.alice }, async (tx) => {
      await tx.query('select 1 / 0');
    }),
  ).rejects.toThrow(/division by zero/);

  const { rows } = await app.query<{ user_id: string | null; project_id: string | null }>(
    "select nullif(current_setting('mandu.user_id', true), '') as user_id, nullif(current_setting('mandu.project_id', true), '') as project_id",
  );
  expect(rows[0]).toEqual({ user_id: null, project_id: null });
});

test('참여하지 않은 프로젝트는 있는지조차 알 수 없다', async () => {
  const f = await seed();

  const attempt = withScope(app, { userId: f.alice, project: f.bobProject.publicId }, async (tx) => tx.query('select 1'));
  await expect(attempt).rejects.toThrow(ScopeError);

  // 없는 프로젝트와 같은 사유로 거절해, 응답만으로 프로젝트의 존재를 구분할 수 없게 한다.
  const missing = withScope(app, { userId: f.alice, project: randomUUID() }, async (tx) => tx.query('select 1'));
  const [denied, absent] = await Promise.allSettled([attempt, missing]);
  expect(denied.status).toBe('rejected');
  expect(absent.status).toBe('rejected');
  expect((denied as PromiseRejectedResult).reason.message).toBe((absent as PromiseRejectedResult).reason.message);
});

test('프로젝트 범위 안에서는 그 프로젝트의 구성원만 보인다', async () => {
  const f = await seed();

  const outside = await withScope(app, { userId: f.alice }, async (tx) => {
    return (await tx.query<{ id: string }>('select id from mandu.users order by id')).rows.map((row) => row.id);
  });
  expect(outside).toEqual([f.alice]);

  const inside = await withScope(app, { userId: f.alice, project: f.aliceProject.publicId }, async (tx) => {
    const users = (await tx.query<{ id: string }>('select id from mandu.users order by id')).rows.map((row) => row.id);
    const members = (await tx.query<{ user_id: string; role: string }>('select user_id, role from mandu.memberships order by user_id')).rows;
    return { users, members };
  });
  expect(inside.users).toEqual([f.alice, f.carol]);
  expect(inside.members).toEqual([
    { user_id: f.alice, role: 'owner' },
    { user_id: f.carol, role: 'member' },
  ]);
  expect(inside.users).not.toContain(f.bob);
});

test('구성원에서 제외하면 같은 연결의 다음 요청부터 접근이 거절된다', async () => {
  const f = await seed();
  expect(await projectNames(f.carol)).toEqual([f.aliceProject.name]);

  await owner.query("update mandu.memberships set state = 'removed' where project_id = $1 and user_id = $2", [f.aliceProject.id, f.carol]);

  expect(await projectNames(f.carol)).toEqual([]);
  await expect(withScope(app, { userId: f.carol, project: f.aliceProject.publicId }, async (tx) => tx.query('select 1'))).rejects.toThrow(ScopeError);
  // 남은 구성원에게도 제외된 사람은 보이지 않는다.
  const members = await withScope(app, { userId: f.alice, project: f.aliceProject.publicId }, async (tx) => {
    return (await tx.query<{ id: string }>('select id from mandu.users order by id')).rows.map((row) => row.id);
  });
  expect(members).toEqual([f.alice]);
});

test('프로젝트 범위를 잘못 적용해도 구성원이 아니면 그 프로젝트의 사람이 보이지 않는다', async () => {
  const f = await seed();
  await owner.query("update mandu.memberships set state = 'removed' where project_id = $1 and user_id = $2", [f.aliceProject.id, f.carol]);

  // withScope를 거치지 않고 범위 값을 직접 넣는다. API가 구성원 확인을 빠뜨린 경우를 가정한다.
  async function peopleSeenBy(userId: string): Promise<{ users: string[]; members: string[] }> {
    const client = await app.connect();
    try {
      await client.query('begin read only');
      await client.query("select set_config('mandu.user_id', $1, true), set_config('mandu.project_id', $2, true)", [userId, f.aliceProject.id]);
      const users = (await client.query<{ id: string }>('select id from mandu.users order by id')).rows.map((row) => row.id);
      const members = (await client.query<{ user_id: string }>('select user_id from mandu.memberships where project_id = $1 order by user_id', [f.aliceProject.id])).rows.map((row) => row.user_id);
      return { users, members };
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  // 제외된 사람: 자기 계정과 자기 구성원 기록만 보인다.
  expect(await peopleSeenBy(f.carol)).toEqual({ users: [f.carol], members: [f.carol] });
  // 참여한 적 없는 사람: 자기 계정만 보인다.
  expect(await peopleSeenBy(f.bob)).toEqual({ users: [f.bob], members: [] });
});

test('앱 계정은 구성원과 권한을 직접 고칠 수 없다', async () => {
  const f = await seed();
  const statements: Array<[string, unknown[]]> = [
    ["insert into mandu.memberships (project_id, user_id, role) values ($1, $2, 'owner')", [f.bobProject.id, f.alice]],
    ["update mandu.memberships set role = 'owner' where user_id = $1", [f.carol]],
    ['update mandu.users set is_install_admin = true, can_create_projects = true where id = $1', [f.alice]],
    ['update mandu.projects set owner_id = $1 where id = $2', [f.alice, f.bobProject.id]],
    ['delete from mandu.memberships where user_id = $1', [f.bob]],
  ];
  for (const [text, params] of statements) {
    await expect(
      withScope(app, { userId: f.alice, access: 'write' }, async (tx) => tx.query(text, params)),
      text,
    ).rejects.toThrow(/permission denied/);
  }
  expect(await projectNames(f.alice)).toEqual([f.aliceProject.name]);
});

test('읽기 요청에서는 쓰기가 거절된다', async () => {
  const f = await seed();
  await expect(
    withScope(app, { userId: f.alice }, async (tx) => tx.query('create temporary table scratch (id int)')),
  ).rejects.toThrow(/read-only transaction/);
});

test('사용자 범위가 숫자가 아니면 조회 전에 거절한다', async () => {
  await expect(withScope(app, { userId: "1'; reset role; --" }, async (tx) => tx.query('select 1'))).rejects.toThrow(ScopeError);
  await expect(withScope(app, { userId: '' }, async (tx) => tx.query('select 1'))).rejects.toThrow(ScopeError);
});

test('처음 로그인한 계정에는 관리 권한도 프로젝트 생성 권한도 없다', async () => {
  const login = { issuer: 'https://login.test/realms/mandu', subject: randomUUID(), displayName: '첫 사용자' };

  const first = await signIn(app, login);
  expect(first).toMatchObject({ displayName: '첫 사용자', isInstallAdmin: false, canCreateProjects: false });
  expect(await projectNames(first.id)).toEqual([]);

  // 다시 로그인하면 같은 계정이고, 표시 이름만 로그인 정보를 따라 바뀐다.
  const again = await signIn(app, { ...login, displayName: '바뀐 이름' });
  expect(again.id).toBe(first.id);
  expect(again.publicId).toBe(first.publicId);
  expect(again.displayName).toBe('바뀐 이름');

  // 발급자가 다르면 같은 식별자라도 다른 계정이다.
  const other = await signIn(app, { ...login, issuer: 'https://other.test/realms/mandu' });
  expect(other.id).not.toBe(first.id);
});

test('운영자가 준 권한은 다시 로그인해도 유지되고, 로그인으로 생기지는 않는다', async () => {
  const login = { issuer: 'https://login.test/realms/mandu', subject: randomUUID(), displayName: '운영자가 지정한 계정' };
  const first = await signIn(app, login);
  await owner.query('update mandu.users set can_create_projects = true where id = $1', [first.id]);

  expect(await signIn(app, login)).toMatchObject({ isInstallAdmin: false, canCreateProjects: true });
});

test('테이블을 소유하거나 행 보안을 우회하는 계정으로는 서비스를 시작할 수 없다', async () => {
  await expect(assertAppRole(app)).resolves.toBeUndefined();
  await expect(assertAppRole(owner)).rejects.toThrow(/mandu_migrator/);
});
