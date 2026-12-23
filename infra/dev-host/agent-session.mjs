// 개발 서버에서 AI 팀원의 계정과 로그인 세션을 운영자가 발급한다. dev-host.sh agent-session 으로만 실행한다.
//
// AI는 사람의 Google, GitHub 계정이나 비밀번호로 로그인하지 않는다. 대신 이 서버의 운영자가
// "이 서버가 발급한 AI 계정"이라는 별도 발급자(urn:mandu:dev-host:agent)로 계정을 만들고 세션을 내준다.
//   - 이 발급자의 계정에만 세션을 만든다. 로그인 서버(Keycloak)로 들어오는 사람 계정의 세션은 만들 수 없다.
//   - 계정을 만들었다고 프로젝트가 보이지는 않는다. 다른 구성원처럼 소유자나 관리자가 초대해야 한다.
//   - 세션은 8시간 뒤 만료된다. 쿠키 값은 화면에 내보내지 않고 본인만 읽을 수 있는 파일에만 쓴다.
// 정식 연결 방식(워커 인증서와 MCP)이 생기면 이 방식은 없앤다.
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const ISSUER = 'urn:mandu:dev-host:agent';
const TTL_HOURS = 8;
const [name, displayName, host, outFile] = process.argv.slice(2);
const secret = process.env.MANDU_SESSION_SECRET ?? '';

if (!/^[a-z][a-z0-9-]{0,31}$/.test(name ?? '') || !displayName || !host || !outFile || secret.length < 32) {
  console.error('사용법: dev-host.sh agent-session <이름> [표시 이름]');
  process.exit(2);
}

const client = new pg.Client({ application_name: 'mandu-agent-session' });
await client.connect();
try {
  await client.query('begin');
  const { rows } = await client.query(
    `insert into mandu.users as u (issuer, subject, display_name, last_login_at) values ($1, $2, $3, now())
     on conflict (issuer, subject) do update set display_name = excluded.display_name, last_login_at = now()
       where u.disabled_at is null
     returning u.id, u.public_id`,
    [ISSUER, name, displayName],
  );
  if (rows.length === 0) throw new Error('이 계정은 정지돼 있습니다.');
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
} catch (error) {
  await client.query('rollback').catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end();
}
