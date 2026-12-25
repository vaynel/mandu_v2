// 개발 서버에서 AI 팀원의 계정과, 화면을 보는 데만 쓰는 브라우저 세션을 운영자가 발급한다. dev-host.sh agent-session 으로만 실행한다.
//
// AI는 사람의 Google, GitHub 계정이나 비밀번호로 로그인하지 않는다. 대신 이 서버의 운영자가
// "이 서버가 발급한 AI 계정"이라는 별도 발급자(urn:mandu:dev-host:agent)로 계정을 만들고 세션을 내준다.
//   - 이 세션은 읽기만 된다. 배포한 화면을 열어 확인하고 그림을 찍는 데 쓴다(agent-view.mjs).
//     AI 팀원 계정의 브라우저 세션으로 보낸 쓰기는 API와 DB가 모두 거절한다(session.read_only).
//     업무 등록, 결과 적기, 그림 붙이기 같은 쓰기는 dev-host.sh agent-token 으로 발급한 토큰과 워커 주소(/worker/v1)로 한다.
//   - 이 발급자의 계정에만 세션을 만든다. 로그인 서버(Keycloak)로 들어오는 사람 계정의 세션은 만들 수 없다.
//   - 계정은 AI 팀원(kind = 'agent')으로 만들고 책임지는 사람(사람 계정의 계정 코드)을 함께 정한다.
//     책임지는 사람이 없거나 정지된 AI 계정은 세션이 있어도 모든 요청이 거절된다. 이미 정해진 계정은 생략하면 그대로 둔다.
//   - 계정을 만들었다고 프로젝트가 보이지는 않는다. 다른 구성원처럼 소유자나 관리자가 초대하고 책임지는 사람이 수락해야 한다.
//   - 세션은 8시간 뒤 만료된다. 쿠키 값은 화면에 내보내지 않고 본인만 읽을 수 있는 파일에만 쓴다.
// 이 스크립트는 테이블을 소유한 마이그레이션 계정과 API의 세션 비밀값을 쓴다(운영자만 실행한다).
// 만드는 세션이 읽기 전용이 되어, 이 세션 파일이 새어 나가도 그 AI 계정이 볼 수 있는 것을 읽는 데 그친다.
// 워커 등록과 화면 확인의 정식 방식이 생기면 이 방식은 없앤다.
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const ISSUER = 'urn:mandu:dev-host:agent';
const TTL_HOURS = 8;
const [name, displayName, host, outFile, manager = ''] = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const secret = process.env.MANDU_SESSION_SECRET ?? '';

if (!/^[a-z][a-z0-9-]{0,31}$/.test(name ?? '') || !displayName || !host || !outFile || secret.length < 32 || (manager !== '' && !UUID.test(manager))) {
  console.error('사용법: dev-host.sh agent-session <이름> [표시 이름] [책임지는 사람의 계정 코드]');
  process.exit(2);
}

const client = new pg.Client({ application_name: 'mandu-agent-session' });
await client.connect();
try {
  await client.query('begin');
  // 책임지는 사람은 정지되지 않은 사람 계정이어야 한다.
  let managerId = null;
  if (manager !== '') {
    const found = await client.query("select id from mandu.users where public_id = $1 and kind = 'human' and disabled_at is null", [manager]);
    if (found.rows.length === 0) throw new Error('책임지는 사람의 계정 코드가 맞지 않습니다. 정지되지 않은 사람 계정이어야 합니다.');
    managerId = found.rows[0].id;
  }
  const { rows } = await client.query(
    `insert into mandu.users as u (issuer, subject, display_name, last_login_at, kind, managed_by) values ($1, $2, $3, now(), 'agent', $4)
     on conflict (issuer, subject) do update set display_name = excluded.display_name, last_login_at = now(),
       managed_by = coalesce(excluded.managed_by, u.managed_by)
       where u.disabled_at is null and u.kind = 'agent'
     returning u.id, u.public_id, u.managed_by`,
    [ISSUER, name, displayName, managerId],
  );
  if (rows.length === 0) throw new Error('이 계정은 정지돼 있습니다.');
  if (rows[0].managed_by === null) {
    throw new Error('이 AI 계정을 책임지는 사람이 정해지지 않았습니다. 책임지는 사람의 계정 코드를 함께 주세요.');
  }
  const token = randomBytes(32).toString('base64url');
  // API와 같은 방식으로 지문을 만든다(apps/api/src/auth/session.ts).
  const hash = createHmac('sha256', secret).update(token, 'utf8').digest();
  const created = await client.query('select mandu.create_session($1, $2, make_interval(hours => $3)) as expires_at', [hash, rows[0].id, TTL_HOURS]);
  await client.query('commit');

  const expires = new Date(created.rows[0].expires_at);
  // Playwright가 읽는 저장 상태 형식. 브라우저에 세션 쿠키 하나만 넣는다.
  const state = {
    cookies: [{ name: '__Host-mandu_session', value: token, domain: host, path: '/', expires: Math.floor(expires.getTime() / 1000), httpOnly: true, secure: true, sameSite: 'Lax' }],
    origins: [],
  };
  writeFileSync(outFile, JSON.stringify(state), { mode: 0o600 });
  chmodSync(outFile, 0o600);
  console.log(`계정 코드: ${rows[0].public_id}`);
  console.log(`세션 만료: ${expires.toISOString()}`);
  console.log(`브라우저 상태 파일: ${outFile}`);
  console.log('이 세션은 읽기만 됩니다. 쓰기는 dev-host.sh agent-token 으로 발급한 토큰으로 합니다.');
} catch (error) {
  await client.query('rollback').catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
