import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { planMigrations } from './plan.js';

const MIGRATIONS = new URL('../migrations/', import.meta.url);
// 여러 프로세스가 동시에 마이그레이션하지 않게 하는 잠금 번호. 다른 용도로 쓰지 않는다.
const LOCK_KEY = 7_203_001;

export interface MigrateResult {
  /** 이번 실행에서 새로 적용한 파일. */
  applied: string[];
}

/**
 * migrations 폴더의 SQL을 이름 순서대로 한 번씩 적용한다. 테이블을 소유하는 마이그레이션 계정으로 실행한다.
 * 파일마다 한 트랜잭션이며, 이미 적용한 파일의 내용이 바뀌었으면 아무것도 하지 않고 멈춘다.
 * 접속 정보를 생략하면 PGHOST 등 표준 환경 변수를 쓴다.
 */
export async function migrate(connection: pg.ClientConfig = {}): Promise<MigrateResult> {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => {
      const sql = readFileSync(new URL(name, MIGRATIONS), 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
  const client = new pg.Client({ ...connection, application_name: 'mandu-migrate' });
  await client.connect();
  try {
    // 슈퍼유저가 만든 함수는 슈퍼유저 권한으로 실행되어 행 보안을 모두 벗어난다.
    const role = await client.query<{ rolsuper: boolean }>('select rolsuper from pg_roles where rolname = current_user');
    if (role.rows[0]?.rolsuper !== false) throw new Error('Refusing to migrate as a superuser; use the migration role');
    await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`
      create schema if not exists mandu_migrations;
      create table if not exists mandu_migrations.applied (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      );
    `);
    const known = new Map(
      (await client.query<{ name: string; checksum: string }>('select name, checksum from mandu_migrations.applied')).rows.map((row) => [
        row.name,
        row.checksum,
      ]),
    );

    const pending = planMigrations(files, known).map((name) => files.find((file) => file.name === name)!);

    for (const { name, sql, checksum } of pending) {
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into mandu_migrations.applied (name, checksum) values ($1, $2)', [name, checksum]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration ${name} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }
    return { applied: pending.map((migration) => migration.name) };
  } finally {
    await client.end();
  }
}
