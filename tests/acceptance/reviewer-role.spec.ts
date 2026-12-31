import { randomUUID } from 'node:crypto';
import { createPool, migrate, type Pool } from '@mandu/db';
import { expect, test } from '@playwright/test';
import { apiServerEnv, migratorDb, superuserDb } from './env.js';
import { addProject, addSignedInUser, type SeededProject, type SeededUser } from './fixtures.js';

// 이전 역할과 경합 상황을 재현할 때 쓰는 제약과 트리거는 시험 전용 DB에만 둔다.
async function withReviews(run: (f: {
  query: Pool['query'];
  create: () => Promise<string>;
  detail: (id: string) => Promise<{ version: number; stepPosition: number; reviewer: { id: string } | null; currentReviewerOptions: string[] }>;
  lead: SeededUser; reviewer: SeededUser; other: SeededUser; project: SeededProject;
}) => Promise<void>) {
  const database = 'mandu_reviewer_' + randomUUID().replaceAll('-', '');
  const admin = createPool({ ...superuserDb, database: 'postgres' });
  const connection = { ...migratorDb, database };
  const db = createPool({ ...connection, max: 1 });
  await admin.query(`create database ${database} owner mandu_migrator`);
  try {
    await admin.query(`revoke all on database ${database} from public`);
    await migrate(connection);
    const user = (name: string) => addSignedInUser(db, name, apiServerEnv.MANDU_SESSION_SECRET!);
    const lead = await user('소유자');
    const reviewer = await user('리뷰어');
    const other = await user('팀원');
    const project = await addProject(db, '이전 역할', lead.id, { [reviewer.id]: 'member', [other.id]: 'member' });
    await db.query("select set_config('mandu.user_id', $1, false)", [lead.id]);
    const create = async () => {
      const task = (await db.query('select mandu.create_task($1, $2) as id', [project.publicId,
        { title: '조회 전용 전환', ownerId: lead.publicId, result: '확인 완료' }])).rows[0].id;
      for (const changes of [{ status: 'active' }, { step: 'next' }, { step: 'next', reviewerId: reviewer.publicId }]) {
        await db.query("select mandu.apply_task_change(public_id,version,$2,'{}') from mandu.tasks where public_id=$1", [task, changes]);
      }
      return task;
    };
    const detail = async (id: string) => (await db.query('select mandu.task_detail($1) as task', [id])).rows[0].task;
    await run({ query: db.query.bind(db), create, detail, lead, reviewer, other, project });
  } finally {
    await db.end();
    await admin.query(`drop database ${database}`);
    await admin.end();
  }
}

test('리뷰어의 조회 전용 전환 시 지정을 풀고 책임자에게 알린다', async () => {
  await withReviews(async ({ query, create, detail, lead, reviewer, other, project }) => {
    const task = await create();
    // 009에서 없앤 역할을 여기에서만 허용한다.
    const before = await detail(task);
    expect(before.reviewer?.id).toBe(reviewer.publicId);
    await query(`alter table mandu.memberships drop constraint memberships_role_check,
      add constraint memberships_role_check check (role in ('owner','admin','member','viewer'))`);
    await query("update mandu.memberships set role='viewer' where project_id=$1 and user_id=$2", [project.id, reviewer.id]);
    const after = await detail(task);
    expect(after).toMatchObject({ reviewer: null, version: before.version + 1, stepPosition: before.stepPosition });
    expect(after.currentReviewerOptions).toEqual([other.publicId]);
    expect((await query('select recipient,kind from mandu.notifications where closed_at is null order by recipient')).rows)
      .toEqual([{ recipient: lead.id, kind: 'reviewerLeft' }, { recipient: other.id, kind: 'review' }]);
  });
});

test('계정 정지로 여러 지정을 풀 때 그사이 교체된 리뷰어는 유지한다', async () => {
  await withReviews(async ({ query, create, detail, reviewer, other }) => {
    await create();
    const second = await create();
    // 첫 업무 해제 직후, 이미 조회한 두 번째 업무의 지정이 바뀌는 순서를 고정한다.
    await query(`create function switch_next() returns trigger language plpgsql as $$
      declare k mandu.tasks;
      begin
        select * into k from mandu.tasks where id>old.task_id order by id limit 1 for update;
        if found then perform mandu_private.replace_reviewer(k,(select max(id) from mandu.users),false); end if;
        return old;
      end $$;
      create trigger switch_next after delete on mandu.task_reviewers for each row execute function switch_next()`);
    await query('update mandu.users set disabled_at=now() where id=$1', [reviewer.id]);
    expect((await detail(second)).reviewer?.id).toBe(other.publicId);
  });
});
