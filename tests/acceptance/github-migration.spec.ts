import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createPool, migrate } from '@mandu/db';
import { expect, test } from '@playwright/test';
import { migratorDb, superuserDb } from './env.js';
import { addProject } from './fixtures.js';

const folder = new URL('../../packages/db/migrations/', import.meta.url);
const files = readdirSync(folder).filter((name) => name.endsWith('.sql')).sort();

for (const initial of ['빈 DB', '051까지 적용한 DB'] as const) {
  test(initial + '에서 저장소 조회와 검수 기록을 유지하고 사용하지 않는 표만 제거한다', async () => {
    const name = 'mandu_github_' + randomUUID().replaceAll('-', '');
    const admin = createPool({ ...superuserDb, database: 'postgres' });
    const connection = { ...migratorDb, database: name };
    const db = createPool(connection);
    await admin.query(`create database ${name} owner mandu_migrator`);
    try {
      await admin.query(`revoke all on database ${name} from public`);
      await admin.query(`grant connect on database ${name} to mandu_app`);
      if (initial === '빈 DB') {
        expect((await migrate(connection)).applied).toEqual(files);
      } else {
        await db.query(`create schema mandu_migrations;
          create table mandu_migrations.applied (name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
        for (const file of files.filter((file) => file < '052')) {
          const sql = readFileSync(new URL(file, folder), 'utf8');
          await db.query(sql);
          await db.query('insert into mandu_migrations.applied (name,checksum) values ($1,$2)', [file, createHash('sha256').update(sql).digest('hex')]);
        }
        const owner = (await db.query("insert into mandu.users (issuer,subject,display_name) values ('test','owner','소유자') returning id")).rows[0]!.id;
        const project = await addProject(db, '이전 프로젝트', owner);
        await db.query(`insert into mandu.github_connections(project_id,fingerprint) values ($1,repeat('a',64))`, [project.id]);
        await db.query(`insert into mandu.tasks(project_id,title,created_by,position) values ($1,'검수 대상',$2,1)`, [project.id, owner]);
        await db.query(`
          insert into mandu.task_revisions(project_id,task_id,revision,goal,criteria,created_by)
            select project_id,id,revision,goal,criteria,created_by from mandu.tasks;
          insert into mandu.task_changes(task_id,version,changed_by,changes)
            select id,version,created_by,'{"pullRequested":{"to":"topic → main"}}' from mandu.tasks;
          insert into mandu.github_pulls(project_id,generation,task_id,number,head)
            select project_id,generation,id,42,repeat('b',40) from mandu.tasks join mandu.github_connections using(project_id);
          insert into mandu.inspections(project_id,task_id,revision,reviewer,verdict,opinion,results,heads,generation,step)
            select project_id,id,revision,created_by,'changes','다시 확인','[]','[]',generation,'check'
            from mandu.tasks join mandu.github_connections using(project_id);
          insert into mandu.pull_requests(project_id,recorder,generation,repository,actor,operation,source,target,dispatch)
            select project_id,created_by,generation,1,created_by,gen_random_uuid(),'topic','main',true
            from mandu.tasks join mandu.github_connections using(project_id)`);
        const snapshot = async () => (await db.query(`select
          (select jsonb_agg(k) from mandu.tasks k) as tasks,
          (select jsonb_agg(c order by id) from mandu.task_changes c) as history,
          (select jsonb_agg(i) from mandu.inspections i) as inspections,
          (select jsonb_agg(p) from mandu.github_pulls p) as links,
          (select generation from mandu.github_connections) as generation`)).rows;
        const before = await snapshot();
        await expect(migrate(connection)).rejects.toThrow('mandu.pull_requests is not empty');
        expect((await db.query(`select create_pulls, (select count(*)::int from mandu.pull_requests) as rows,
          to_regprocedure('mandu.pull_creation(uuid)') is not null as callable from mandu.github_connections`)).rows)
          .toEqual([{ create_pulls: false, rows: 1, callable: true }]);
        expect(await snapshot()).toEqual(before);
        // 이 시험 전용 DB에서 방금 넣은 한 건만 비워 정상 경로를 확인한다.
        await db.query('delete from mandu.pull_requests');
        expect((await migrate(connection)).applied).toEqual(files.filter((file) => file >= '052'));
        expect(await snapshot()).toEqual(before);
        const card = (await db.query('select mandu_private.task_card(k) as card from mandu.tasks k')).rows[0]!.card;
        expect(card).toMatchObject({ title: '검수 대상', flowLocked: 0 });
        expect(card).not.toHaveProperty('pullPending');
      }
      expect((await db.query(`select to_regclass('mandu.pull_requests') as requests, to_regprocedure('mandu.pull_creation(uuid)') as fn,
        exists(select from information_schema.columns where table_schema='mandu' and table_name='github_connections'
          and column_name='create_pulls') as flag`)).rows).toEqual([{ requests: null, fn: null, flag: false }]);
      expect((await migrate(connection)).applied).toEqual([]);
    } finally {
      await db.end();
      await admin.query(`drop database ${name}`);
      await admin.end();
    }
  });
}
