import { randomUUID } from 'node:crypto';
import type { Pool } from '@mandu/db';

/* 시험 자료를 넣는 도우미. 테이블을 소유한 마이그레이션 계정의 연결(owner)로만 쓴다. */

export interface SeededProject {
  id: string;
  publicId: string;
  name: string;
}

export async function addUser(owner: Pool, label: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    'insert into mandu.users (issuer, subject, display_name) values ($1, $2, $3) returning id',
    ['https://login.test/realms/mandu', randomUUID(), label],
  );
  return rows[0]!.id;
}

/** 프로젝트와 소유자 구성원을 한 트랜잭션에서 넣는다. members는 사용자 번호별 역할이다. */
export async function addProject(owner: Pool, name: string, ownerId: string, members: Record<string, string> = {}): Promise<SeededProject> {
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

export async function removeMember(owner: Pool, projectId: string, userId: string): Promise<void> {
  await owner.query("update mandu.memberships set state = 'removed', updated_at = now() where project_id = $1 and user_id = $2", [projectId, userId]);
}
